"""Hold an exclusive Windows handle through a no-overwrite rename."""
from __future__ import annotations

import ctypes
import hashlib
import os
import stat
from contextlib import contextmanager
from ctypes import wintypes

from .replay_files import CLOUD_PLACEHOLDER_ATTRIBUTES

_KERNEL = ctypes.WinDLL("kernel32", use_last_error=True)
_CREATE_FILE = _KERNEL.CreateFileW
_CREATE_FILE.argtypes = (wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                         wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE)
_CREATE_FILE.restype = wintypes.HANDLE
_CLOSE = _KERNEL.CloseHandle
_CLOSE.argtypes = (wintypes.HANDLE,)
_READ = _KERNEL.ReadFile
_READ.argtypes = (wintypes.HANDLE, wintypes.LPVOID, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), wintypes.LPVOID)
_READ.restype = wintypes.BOOL
_SET_FILE_INFO = _KERNEL.SetFileInformationByHandle
_SET_FILE_INFO.argtypes = (wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD)
_SET_FILE_INFO.restype = wintypes.BOOL
_GET_FILE_INFO = _KERNEL.GetFileInformationByHandleEx
_GET_FILE_INFO.argtypes = _SET_FILE_INFO.argtypes
_GET_FILE_INFO.restype = wintypes.BOOL
_SET_FILE_TIME = _KERNEL.SetFileTime
_SET_FILE_TIME.argtypes = (wintypes.HANDLE, ctypes.POINTER(wintypes.FILETIME), ctypes.POINTER(wintypes.FILETIME),
                           ctypes.POINTER(wintypes.FILETIME))
_SET_FILE_TIME.restype = wintypes.BOOL

_INVALID_HANDLE = wintypes.HANDLE(-1).value
_READ_ATTRIBUTES = 0x80
_WRITE_ATTRIBUTES = 0x100
_GENERIC_READ = 0x80000000
_DELETE = 0x10000
_OPEN_EXISTING = 3
_OPEN_REPARSE_POINT = 0x00200000
_BACKUP_SEMANTICS = 0x02000000  # Needed to open a directory handle.
_SHARE_ALL = 0x7  # Read, write and delete sharing.
_FILETIME_EPOCH_OFFSET = 116444736000000000  # 100 ns intervals between 1601 and 1970.
_FILE_RENAME_INFO = 3
_FILE_ATTRIBUTE_TAG_INFO = 9
_FILE_DISPOSITION_INFO_EX = 21
_DISPOSITION_DELETE = 0x1
_DISPOSITION_IGNORE_READONLY = 0x10
_HANDLE_EOF = 38


class _RenameInfo(ctypes.Structure):
    _fields_ = [("flags", wintypes.DWORD), ("root", wintypes.HANDLE),
                ("name_bytes", wintypes.DWORD), ("name", wintypes.WCHAR * 1)]


class _AttributeTagInfo(ctypes.Structure):
    _fields_ = [("attributes", wintypes.DWORD), ("reparse_tag", wintypes.DWORD)]


@contextmanager
def _open_handle(path, access, flags=0, *, share=0):
    handle = _CREATE_FILE(os.fspath(path), access, share, None, _OPEN_EXISTING, flags, None)
    if handle == _INVALID_HANDLE:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        yield handle
    finally:
        _CLOSE(handle)


def check_readable(path):
    with _open_handle(path, _GENERIC_READ, _OPEN_REPARSE_POINT):
        pass


def _check_identity(path, expected):
    # Read the directory entry under the no-delete-sharing handle.
    info = path.lstat()
    if (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns) != expected:
        raise OSError("Source changed since preview")
    if getattr(info, "st_file_attributes", 0) & CLOUD_PLACEHOLDER_ATTRIBUTES:
        raise OSError("Available online only")


def _handle_sha256(handle, expected_size):
    digest = hashlib.sha256()
    buffer = ctypes.create_string_buffer(256 * 1024)
    data = memoryview(buffer).cast("B")
    received = wintypes.DWORD()
    total = 0
    while True:
        if not _READ(handle, buffer, len(data), ctypes.byref(received), None):
            error = ctypes.get_last_error()
            if error != _HANDLE_EOF:
                raise ctypes.WinError(error)
            break
        count = received.value
        if not count:
            break
        total += count
        if total > expected_size:
            raise OSError("File changed while reading")
        digest.update(data[:count])
    if total != expected_size:
        raise OSError("File changed while reading")
    return digest.hexdigest()


def file_sha256(path, expected):
    with _open_handle(path, _GENERIC_READ, _OPEN_REPARSE_POINT) as handle:
        _check_identity(path, expected)
        return _handle_sha256(handle, expected[2])


def rename(source, target, expected, sha256):
    access = _GENERIC_READ if sha256 is not None else _READ_ATTRIBUTES
    with _open_handle(source, _DELETE | access, _OPEN_REPARSE_POINT) as handle:
        _check_identity(source, expected)
        if sha256 is not None and _handle_sha256(handle, expected[2]) != sha256:
            raise OSError("Source content changed since preview")
        encoded = os.fspath(target).encode("utf-16-le")
        size = max(ctypes.sizeof(_RenameInfo), _RenameInfo.name.offset + len(encoded) + 2)
        memory = ctypes.create_string_buffer(size)
        rename_info = _RenameInfo.from_buffer(memory)
        rename_info.name_bytes = len(encoded)
        # Zeroed flags leave ReplaceIfExists unset, so a late collision fails.
        ctypes.memmove(ctypes.addressof(memory) + _RenameInfo.name.offset, encoded, len(encoded))
        if not _SET_FILE_INFO(handle, _FILE_RENAME_INFO, memory, size):
            raise ctypes.WinError(ctypes.get_last_error())


def set_folder_mtime(path, mtime_ns):
    ticks = _FILETIME_EPOCH_OFFSET + mtime_ns // 100
    timestamp = wintypes.FILETIME(ticks & 0xFFFFFFFF, ticks >> 32)
    with _open_handle(path, _WRITE_ATTRIBUTES, _BACKUP_SEMANTICS | _OPEN_REPARSE_POINT, share=_SHARE_ALL) as handle:
        if not _SET_FILE_TIME(handle, None, None, ctypes.byref(timestamp)):
            raise ctypes.WinError(ctypes.get_last_error())


def remove_empty_readonly_folder(path):
    access = _DELETE | _READ_ATTRIBUTES
    with _open_handle(path, access, _BACKUP_SEMANTICS | _OPEN_REPARSE_POINT, share=_SHARE_ALL) as handle:
        info = _AttributeTagInfo()
        if not _GET_FILE_INFO(handle, _FILE_ATTRIBUTE_TAG_INFO, ctypes.byref(info), ctypes.sizeof(info)):
            raise ctypes.WinError(ctypes.get_last_error())
        if not info.attributes & stat.FILE_ATTRIBUTE_DIRECTORY or info.attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise OSError("Not a regular folder")
        # Windows rejects the request if the folder still contains any files.
        flags = wintypes.DWORD(_DISPOSITION_DELETE | _DISPOSITION_IGNORE_READONLY)
        if not _SET_FILE_INFO(handle, _FILE_DISPOSITION_INFO_EX, ctypes.byref(flags), ctypes.sizeof(flags)):
            raise ctypes.WinError(ctypes.get_last_error())
