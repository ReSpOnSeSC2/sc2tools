"""Hold an exclusive Windows handle through a no-overwrite rename."""
from __future__ import annotations

import ctypes
import os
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
_SET_FILE_INFO = _KERNEL.SetFileInformationByHandle
_SET_FILE_INFO.argtypes = (wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD)
_SET_FILE_INFO.restype = wintypes.BOOL

_INVALID_HANDLE = wintypes.HANDLE(-1).value
_READ_ATTRIBUTES = 0x80
_GENERIC_READ = 0x80000000
_DELETE = 0x10000
_OPEN_EXISTING = 3
_OPEN_REPARSE_POINT = 0x00200000
_FILE_RENAME_INFO = 3


class _RenameInfo(ctypes.Structure):
    _fields_ = [("flags", wintypes.DWORD), ("root", wintypes.HANDLE),
                ("name_bytes", wintypes.DWORD), ("name", wintypes.WCHAR * 1)]


@contextmanager
def _exclusive(path, access, flags=0):
    handle = _CREATE_FILE(os.fspath(path), access, 0, None, _OPEN_EXISTING, flags, None)
    if handle == _INVALID_HANDLE:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        yield handle
    finally:
        _CLOSE(handle)


def is_open(path):
    try:
        with _exclusive(path, _GENERIC_READ):
            return False
    except OSError:
        return True


def rename(source, target, expected):
    with _exclusive(source, _DELETE | _READ_ATTRIBUTES, _OPEN_REPARSE_POINT) as handle:
        # Inspect the original directory entry without following a link that
        # might have replaced the previewed path before this handle opened.
        info = source.lstat()
        if (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns) != expected:
            raise OSError("Source changed since preview")
        if getattr(info, "st_file_attributes", 0) & CLOUD_PLACEHOLDER_ATTRIBUTES:
            raise OSError("Available online only")
        encoded = os.fspath(target).encode("utf-16-le")
        size = max(ctypes.sizeof(_RenameInfo), _RenameInfo.name.offset + len(encoded) + 2)
        memory = ctypes.create_string_buffer(size)
        rename_info = _RenameInfo.from_buffer(memory)
        rename_info.name_bytes = len(encoded)
        # Zeroed flags leave ReplaceIfExists unset, so a late collision fails.
        ctypes.memmove(ctypes.addressof(memory) + _RenameInfo.name.offset, encoded, len(encoded))
        if not _SET_FILE_INFO(handle, _FILE_RENAME_INFO, memory, size):
            raise ctypes.WinError(ctypes.get_last_error())
