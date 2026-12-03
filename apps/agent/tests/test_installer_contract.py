"""Verify the installer contract and exercise its payload swap in isolation."""
from contextlib import contextmanager, nullcontext
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
from types import SimpleNamespace
import pytest

ROOT=Path(__file__).resolve().parents[1]


def test_options_silent_upgrade_and_opt_in_data_removal_contract():
    source=(ROOT/"packaging/installer.nsi").read_text(encoding="utf-8")
    assert 'Page custom OptionsCreate OptionsLeave' in source
    assert 'MUI_FINISHPAGE_RUN_TEXT "Launch SC2 Tools now"' in source
    assert 'CreateShortCut "${APP_STARTUP_LINK}"' not in source
    init=source.split('Function .onInit',1)[1].split('FunctionEnd',1)[0]
    assert 'StrCpy $StartOnLogin ${BST_CHECKED}' in init
    assert 'ReadRegStr $1 HKCU "${APP_RUN_KEY}" "${APP_RUN_VALUE}"' in init
    assert 'StrCpy $StartOnLogin ${BST_UNCHECKED}' in init
    install=source.split('Section "Install"',1)[1].split('SectionEnd',1)[0]
    upgrade_steps = (
        'Call LockAgentInstaller', 'Call StageAgentPayload', 'taskkill', 'Call CommitAgentPayload',
        'WriteRegStr HKCU "${APP_REG_KEY}"', 'IfSilent 0 silent_relaunch_done',
    )
    positions = [install.index(step) for step in upgrade_steps]
    assert positions == sorted(positions)
    assert install.index('WriteRegStr HKCU "${APP_RUN_KEY}"')<install.index('Delete "${APP_STARTUP_LINK}"')
    assert 'IfSilent 0 silent_relaunch_done' in install
    assert "--start-minimized'" in install
    uninstall=source.split('Section "Uninstall"',1)[1].split('SectionEnd',1)[0]
    assert 'DeleteRegValue HKCU "${APP_RUN_KEY}" "${APP_RUN_VALUE}"' in uninstall
    assert 'StrCpy $DeleteUserData ${BST_UNCHECKED}' in source
    data=uninstall.split('${If} $DeleteUserData == ${BST_CHECKED}',1)[1].split('${EndIf}',1)[0]
    assert 'agent.json' in data and 'player_handle.json' in data
    for folder in ('logs','data','streaming','replay-observations'):
        assert f'RMDir /r "$LOCALAPPDATA\\sc2tools\\{folder}"' in data
    commands=[line.strip() for line in uninstall.splitlines() if line.strip() and not line.strip().startswith(';')]
    assert 'RMDir /r "$INSTDIR"' not in commands
    # Downloaded update setups are a cache: always removed, never only on opt-in.
    always=uninstall.split('${If} $DeleteUserData == ${BST_CHECKED}',1)[0]
    assert 'RMDir /r "$LOCALAPPDATA\\sc2tools\\updates"' in always
    assert not any('replay_folders' in line or 'Documents' in line for line in commands)


def _makensis():
    tool = shutil.which("makensis")
    if tool is None and os.name == "nt":
        for directory in ("C:/Program Files (x86)/NSIS", "C:/Program Files/NSIS"):
            candidate = Path(directory) / "makensis.exe"
            if candidate.is_file():
                return str(candidate)
    if tool is None:
        pytest.skip("NSIS is not installed on this runner")
    return tool


_AGENT_EXE = "sc2tools-agent.exe"
_QT_PAYLOAD = (
    "_internal/PySide6/QtCore.pyd",
    "_internal/PySide6/QtWidgets.pyd",
    "_internal/shiboken6/Shiboken.pyd",
    "_internal/shiboken6/shiboken6.abi3.dll",
)
_OBSOLETE_DLL = "_internal/PySide6/obsolete.dll"
_SETUP_ERROR = "SC2ToolsAgent-setup-error.log"
_USER_FILES = {
    "agent.json": b"fixture user settings",
    "data/dedupe.json": b"fixture sync cursor",
    "logs/agent.log": b"fixture log",
}


def _write_files(root, files):
    for relative_path, contents in files.items():
        target = root / relative_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(contents)


def _fixture_packaging(tmp_path):
    packaging = tmp_path / "packaging"
    packaging.mkdir()
    shutil.copy2(ROOT / "packaging/installer-payload.nsh", packaging)
    payload = {
        _AGENT_EXE: b"new fixture executable, never launched",
        **{name: f"new fixture {name}".encode() for name in _QT_PAYLOAD},
    }
    _write_files(tmp_path / "dist/sc2tools-agent", payload)
    return packaging, payload


def _compile_nsis(tool, source, *options):
    option_prefix = "/" if os.name == "nt" else "-"
    result = subprocess.run(
        [tool, f"{option_prefix}V2", *(option_prefix + value for value in options), str(source)],
        cwd=source.parent,
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr


def test_nsis_compiles_options_and_uninstall_pages_in_fixture_bundle(tmp_path):
    tool = _makensis()
    packaging, _ = _fixture_packaging(tmp_path)
    source = packaging / "installer.nsi"
    shutil.copy2(ROOT / "packaging/installer.nsi", source)
    _compile_nsis(tool, source, "DAGENT_VERSION=0.19.0")
    output = tmp_path / "dist/SC2ToolsAgent-Setup-0.19.0.exe"
    assert output.read_bytes().startswith(b"MZ") and output.stat().st_size > 10000


@contextmanager
def _hold_without_delete_sharing(path):
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    create_file = kernel32.CreateFileW
    create_file.argtypes = [
        wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
        wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE,
    ]
    create_file.restype = wintypes.HANDLE
    close_handle = kernel32.CloseHandle
    close_handle.argtypes = [wintypes.HANDLE]
    close_handle.restype = wintypes.BOOL

    generic_read = 0x80000000
    share_read_and_write = 0x00000003
    open_existing = 3
    backup_semantics = 0x02000000  # Required when opening a directory.
    handle = create_file(str(path), generic_read, share_read_and_write, None, open_existing, backup_semantics, None)
    if handle == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        yield
    finally:
        close_handle(handle)


@pytest.mark.skipif(os.name != "nt", reason="Executing the isolated NSIS fixture requires Windows")
@pytest.mark.parametrize("previous_payload, locked_path", [
    pytest.param(False, None, id="fresh-install"),
    pytest.param(True, None, id="upgrade"),
    pytest.param(True, _AGENT_EXE, id="locked-executable"),
    pytest.param(True, "_internal", id="locked-runtime"),
    pytest.param(True, _QT_PAYLOAD[-1], id="locked-shiboken"),
])
def test_nsis_payload_upgrade_isolates_user_files_and_restores_locked_installs(tmp_path, previous_payload, locked_path):
    tool = _makensis()
    packaging, payload = _fixture_packaging(tmp_path)
    install_dir = tmp_path / "installed"
    setup = tmp_path / "fixture-setup.exe"
    source = packaging / "fixture.nsi"
    # Execute the release's payload functions without invoking the release's shell integration.
    source.write_text(f'''Unicode True
Name "SC2 Tools payload fixture"
RequestExecutionLevel user
SilentInstall silent
OutFile "{setup}"
InstallDir "{install_dir}"
!include "installer-payload.nsh"
Section
    Call StageAgentPayload
    Call CommitAgentPayload
SectionEnd
''', encoding="utf-8")
    _compile_nsis(tool, source)
    assert setup.read_bytes().startswith(b"MZ")

    user_files = _USER_FILES if previous_payload else {}
    before = user_files.copy()
    if previous_payload:
        before.update({name: f"old fixture {name}".encode() for name in payload})
        before[_OBSOLETE_DLL] = b"left behind by the old runtime"
        _write_files(install_dir, before)
        # In-place timestamp checks can retain these stale binaries.
        for name in _QT_PAYLOAD:
            os.utime(install_dir / name, (2000000000, 2000000000))

    outside_runtime = None
    if previous_payload and locked_path is None:
        import _winapi

        outside_runtime = tmp_path / "outside-runtime/replay.SC2Replay"
        outside_runtime.parent.mkdir()
        outside_runtime.write_bytes(b"fixture replay outside the installer-managed paths")
        _winapi.CreateJunction(str(outside_runtime.parent), str(install_dir / "_internal/linked-folder"))

    lock = _hold_without_delete_sharing(install_dir / locked_path) if locked_path else nullcontext()
    with lock:
        result = subprocess.run([str(setup)], cwd=tmp_path, capture_output=True, text=True, timeout=60)

    if locked_path:
        assert result.returncode != 0, result.stdout + result.stderr
        expected = before
    else:
        assert result.returncode == 0, result.stdout + result.stderr
        expected = {**user_files, **payload}
    installed = {
        file.relative_to(install_dir).as_posix(): file.read_bytes()
        for file in install_dir.rglob("*") if file.is_file()
    }
    if locked_path:
        error = installed.pop(_SETUP_ERROR).decode("ascii")
        assert "could not replace its runtime files" in error
    assert installed == expected
    installed_directories = {
        folder.relative_to(install_dir).as_posix()
        for folder in install_dir.rglob("*") if folder.is_dir()
    }
    expected_directories = {
        parent.as_posix() for file in expected for parent in Path(file).parents
        if parent != Path(".")
    }
    assert installed_directories == expected_directories
    if outside_runtime is not None:
        assert outside_runtime.read_bytes() == b"fixture replay outside the installer-managed paths"


@pytest.mark.parametrize('status,signer,timestamp,ok',[
    ('Valid',True,True,True),('NotSigned',False,False,False),
    ('HashMismatch',True,True,False),('Valid',True,False,False),('Valid',False,True,False),
])
def test_signature_verifier_requires_trust_and_timestamp(tmp_path,status,signer,timestamp,ok):
    powershell=shutil.which('pwsh')
    if not powershell:pytest.skip('PowerShell not installed')
    script=r"""
param($Helper,$Status,$Signer,$Timestamp)
function Get-AuthenticodeSignature {
    [pscustomobject]@{Status=$Status;SignerCertificate=$(if ($Signer -eq 'True') {[pscustomobject]@{Subject='Fixture signer'}} else {$null});TimeStamperCertificate=$(if ($Timestamp -eq 'True') {[pscustomobject]@{Subject='Fixture timestamp'}} else {$null})}
}
try { & $Helper -Path 'fixture.exe'; exit 0 } catch { exit 17 }
"""
    file=tmp_path/'check.ps1';file.write_text(script,encoding='utf-8')
    result=subprocess.run([powershell,'-NoProfile','-NonInteractive','-File',str(file),str(ROOT/'packaging/verify-signature.ps1'),status,str(signer),str(timestamp)],capture_output=True,text=True,timeout=15)
    assert result.returncode==(0 if ok else 17),result.stdout+result.stderr


@pytest.mark.parametrize("version", ["0.25.0", "65536.0.0", "0.25.0-rc.1"])
def test_windows_spec_uses_canonical_version_resource(tmp_path, monkeypatch, version):
    # Run the spec with build primitives replaced. No executable is built or run.
    package = tmp_path / "sc2tools_agent"
    package.mkdir()
    (package / "__init__.py").write_text(f'__version__ = "{version}"\n', encoding="utf-8")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setitem(sys.modules, "PyInstaller.compat", SimpleNamespace(is_win=True))
    monkeypatch.setitem(sys.modules, "PyInstaller.utils.hooks", SimpleNamespace(
        collect_all=lambda _: ([], [], []), collect_data_files=lambda _: [], collect_submodules=lambda _: [],
    ))
    resource_factory = SimpleNamespace(
        VSVersionInfo=SimpleNamespace, FixedFileInfo=SimpleNamespace, StringFileInfo=list,
        StringTable=lambda locale, fields: (locale, dict(fields)), StringStruct=lambda key, value: (key, value),
        VarFileInfo=list, VarStruct=lambda key, value: (key, value),
    )
    monkeypatch.setitem(sys.modules, "PyInstaller.utils.win32", SimpleNamespace(versioninfo=resource_factory))
    exe = {}
    build_functions = {
        "Analysis": lambda *args, **kwargs: SimpleNamespace(pure=[], zipped_data=[], scripts=[], binaries=[], zipfiles=[], datas=[]),
        "PYZ": lambda *args, **kwargs: None,
        "EXE": lambda *args, **kwargs: exe.update(kwargs),
        "COLLECT": lambda *args, **kwargs: None,
    }
    spec = str(ROOT / "packaging/sc2tools_agent.spec")
    if version != "0.25.0":
        with pytest.raises(ValueError, match="[Aa]gent version"):
            runpy.run_path(spec, init_globals=build_functions)
        return

    runpy.run_path(spec, init_globals=build_functions)
    resource = exe["version"]
    assert resource.ffi.filevers == resource.ffi.prodvers == (0, 25, 0, 0)
    [(locale, strings)], translations = resource.kids
    assert locale == "040904B0"
    assert strings["FileVersion"] == strings["ProductVersion"] == version
    assert strings["ProductName"] == "SC2 Tools Agent"
    assert strings["OriginalFilename"] == "sc2tools-agent.exe"
    assert translations == [("Translation", [0x0409, 1200])]


def test_packaging_checks_executable_version_before_signing():
    script = (ROOT / "packaging/build-installer.ps1").read_text(encoding="utf-8")
    resolve = script.index("$AgentVersion = Resolve-AgentVersion")
    cleanup = script.index('Invoke-Step "Cleaning build artefacts"')
    metadata = script.index("$fileVersionInfo = (Get-Item -LiteralPath $ExePath).VersionInfo")
    sign = script.index("Sign-AgentFile $ExePath")
    assert resolve < cleanup < metadata < sign
    assert "$fileVersionInfo.ProductVersion -cne $AgentVersion" in script[metadata:sign]
    assert "$fileVersionInfo.FileVersion -cne $AgentVersion" in script[metadata:sign]


def test_requested_version_is_an_assertion_against_the_canonical_release(tmp_path):
    powershell = shutil.which("pwsh")
    if powershell is None:
        pytest.skip("PowerShell not installed")
    package = tmp_path / "sc2tools_agent"
    package.mkdir()
    (package / "__init__.py").write_text('__version__ = "1.2.3"\n', encoding="utf-8")
    fixture = tmp_path / "resolve-version.ps1"
    fixture.write_text(r"""
param($BuildScript)
$ErrorActionPreference = 'Stop'
$AgentRoot = (Get-Location).Path
$ast = [Management.Automation.Language.Parser]::ParseFile($BuildScript, [ref]$null, [ref]$null)
$resolver = $ast.Find({ param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Resolve-AgentVersion'
}, $true)
Invoke-Expression $resolver.Extent.Text
if ((Resolve-AgentVersion) -ne '1.2.3') { throw 'Wrong default build version' }
$Version = '1.2.3'
if ((Resolve-AgentVersion) -ne '1.2.3') { throw 'Wrong explicit build version' }
$Version = '1.2.4'
try { Resolve-AgentVersion | Out-Null } catch {
    if ($_.Exception.Message -like '*does not match the canonical agent version*') { exit 0 }
    throw
}
throw 'Mismatched build version was accepted'
""", encoding="utf-8")
    result = subprocess.run(
        [powershell, "-NoProfile", "-NonInteractive", "-File", str(fixture), str(ROOT / "packaging/build-installer.ps1")],
        cwd=tmp_path, capture_output=True, text=True, timeout=15,
    )
    assert result.returncode == 0, result.stdout + result.stderr


def test_signing_order_keeps_inner_signature_and_hashes_only_final_setup():
    workflow=(ROOT.parents[1]/'.github/workflows/agent-installer.yml').read_text(encoding='utf-8')
    steps=['Build agent bundle','Sign inner executable with SignPath Foundation','Verify and place signed inner executable','Package installer without rebuilding signed bundle','Sign setup executable with SignPath Foundation','Verify and place signed setup executable','Generate SHA-256 sidecar','Upload installer artifact']
    positions=[workflow.index('- name: '+name) for name in steps]
    assert positions==sorted(positions)
    assert '-Installer -PackageOnly' in workflow
    assert workflow.count("if: vars.SIGNPATH_ENABLED == 'true'")==6
    assert workflow.count('draft: true')==2


SIGNPATH_FIXTURE_NAMES=(
    'SIGNPATH_API_TOKEN','SIGNPATH_ORGANIZATION_ID','SIGNPATH_PROJECT_SLUG',
    'SIGNPATH_POLICY_SLUG','SIGNPATH_AGENT_CONFIG','SIGNPATH_INSTALLER_CONFIG',
)
SIGNING_TRIGGERS=[('refs/tags/agent-v0.24.9','tagged'),('refs/heads/fixture-manual','manual')]
UNSIGNED_NOTICE='**Unsigned Windows installer:** this build has no verified publisher or code-signing signature.'


def _workflow_run_block(step_name):
    workflow=(ROOT.parents[1]/'.github/workflows/agent-installer.yml').read_text(encoding='utf-8')
    marker='      - name: '+step_name+'\n'
    assert workflow.count(marker)==1
    step=workflow.split(marker,1)[1].split('\n      - name: ',1)[0]
    block=step.split('        run: |\n',1)[1]
    lines=[]
    for line in block.splitlines():
        if line.strip() and not line.startswith('          '):break
        lines.append(line[10:] if line else '')
    assert lines
    return '\n'.join(lines)+'\n'


def _run_workflow_fixture(tmp_path,step_name,variables):
    powershell=shutil.which('pwsh')
    if not powershell:pytest.skip('PowerShell not installed')
    script=_workflow_run_block(step_name)
    # Evaluate the workflow's actual commands with fixture-only inputs, never Actions or signing providers.
    script=script.replace("'${{ steps.ver.outputs.version }}'","'0.24.9'")
    file=tmp_path/'workflow-step.ps1'
    file.write_text("$ErrorActionPreference = 'Stop'\n"+script,encoding='utf-8')
    environment={name:value for name,value in os.environ.items() if not name.upper().startswith('SIGNPATH_')}
    environment.update(variables)
    return subprocess.run([powershell,'-NoProfile','-NonInteractive','-File',str(file)],cwd=tmp_path,env=environment,capture_output=True,text=True,timeout=15)


@pytest.mark.parametrize('ref,kind',SIGNING_TRIGGERS)
@pytest.mark.parametrize('enabled',[None,'false'])
def test_disabled_signing_allows_tag_and_manual_with_unsigned_summary(tmp_path,ref,kind,enabled):
    summary=tmp_path/'summary.md'
    variables={'GITHUB_REF':ref,'GITHUB_STEP_SUMMARY':str(summary)}
    if enabled is not None:variables['SIGNPATH_ENABLED']=enabled
    result=_run_workflow_fixture(tmp_path,'Check signing configuration',variables)
    assert result.returncode==0,result.stdout+result.stderr
    assert summary.read_text(encoding='utf-8-sig').strip()==f'Unsigned {kind} installer build; no verified publisher or signed-release claim.'


@pytest.mark.parametrize('ref,kind',SIGNING_TRIGGERS)
@pytest.mark.parametrize('missing',[None,*SIGNPATH_FIXTURE_NAMES])
def test_enabled_signing_requires_every_configuration_value(tmp_path,ref,kind,missing):
    summary=tmp_path/'summary.md'
    variables={name:'fixture-only-'+name.lower() for name in SIGNPATH_FIXTURE_NAMES}
    variables.update({'SIGNPATH_ENABLED':'true','GITHUB_REF':ref,'GITHUB_STEP_SUMMARY':str(summary)})
    if missing is not None:del variables[missing]
    result=_run_workflow_fixture(tmp_path,'Check signing configuration',variables)
    if missing is None:
        assert result.returncode==0,result.stdout+result.stderr
    else:
        assert result.returncode!=0
        assert 'Missing signing configuration: '+missing in result.stdout+result.stderr
    assert not summary.exists()


@pytest.mark.parametrize('enabled',[None,'false','true'])
def test_tagged_release_notes_disclose_unsigned_only_when_signing_disabled(tmp_path,enabled):
    (tmp_path/'CHANGELOG.md').write_text('## 0.24.9\n\nFixture release notes.\n\n## 0.24.8\n\nOlder fixture notes.\n',encoding='utf-8')
    variables={}
    if enabled is not None:variables['SIGNPATH_ENABLED']=enabled
    result=_run_workflow_fixture(tmp_path,'Extract release notes from CHANGELOG',variables)
    assert result.returncode==0,result.stdout+result.stderr
    notes=(tmp_path/'RELEASE_NOTES.generated.md').read_text(encoding='utf-8-sig').strip()
    if enabled=='true':
        assert notes=='Fixture release notes.'
        assert not notes.startswith(UNSIGNED_NOTICE)
    else:
        assert notes==UNSIGNED_NOTICE+'\n\nFixture release notes.'
