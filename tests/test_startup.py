"""Integration tests run from the root after npm ci in both apps and UI build."""
import os
import shutil
import socket
import subprocess
import sys
from unittest.mock import Mock

import pytest

import app


def test_demo_requires_private_state_and_exact_https_origin():
    sample = dict(DATABASE_URL="postgresql://db/demo", ENGINE_SHARED_SECRET="x" * 32)
    for origin in ("", "http://demo.example", "https://demo.example/path", "https://*.example",
                   "https://one.example,https://two.example", "https://user@demo.example"):
        with pytest.raises(ValueError, match="HTTPS"):
            app.hosted_demo(dict(sample, GRIDIUM_DEMO_ORIGIN=origin))
    for key in sample:
        with pytest.raises(ValueError, match="PostgreSQL"):
            app.hosted_demo({**sample, key: "", "RAILWAY_PUBLIC_DOMAIN": "demo.example"})
    for provider in ({"RAILWAY_PUBLIC_DOMAIN": "demo.example"}, {"RENDER_EXTERNAL_URL": "https://demo.example"}):
        result = app.hosted_demo({**sample, **provider})
        assert result["ALLOWED_ORIGINS"] == "https://demo.example"
        assert result["AUTH_REQUIRED"] == result["REQUIRE_STORAGE"] == result["GRIDIUM_PUBLIC_DEMO"] == "1"
        assert result["GRIDIUM_JOURNAL"] == "/data/engine.sqlite"


def flight(engine, gateway, *options):
    shell = shutil.which("pwsh") or (os.name == "nt" and shutil.which("powershell.exe"))
    if not shell:
        pytest.fail("Install PowerShell 7 or enable Windows PowerShell 5.1 for flight checks")
    result = subprocess.run(
        [shell, "-NoProfile", "-File", "scripts/e2e-flight-check.ps1",
         "-Engine", engine, "-Gateway", gateway, *options],
        cwd=app.ROOT, capture_output=True, text=True, timeout=65
    )
    print(result.stdout, result.stderr)
    return result


def test_refuse_busy_port(monkeypatch):
    with socket.socket() as listener:
        listener.bind((app.LOCAL, 0))
        listener.listen()
        monkeypatch.setenv("PORT", str(listener.getsockname()[1]))
        result = subprocess.run([sys.executable, "app.py", "--smoke-test"],
                                capture_output=True, text=True, timeout=15)
        print(result.stderr)
        assert result.returncode != 0 and "gateway cannot bind" in result.stderr
        listener.settimeout(2)
        with socket.create_connection(listener.getsockname(), timeout=2) as peer:
            peer.sendall(b"alive")
            with listener.accept()[0] as existing:
                assert existing.recv(5) == b"alive"


def test_bad_config(monkeypatch):
    monkeypatch.setenv("PORT", "65536")
    with pytest.raises(ValueError, match="PORT"):
        app.services(False)
    monkeypatch.setenv("PORT", "8001")
    monkeypatch.setenv("AI_PORT", "8001")
    with pytest.raises(RuntimeError, match="duplicates"):
        app.preflight(app.services(False))


def test_partial_launch_cleanup(monkeypatch):
    child = Mock()
    child.poll.return_value = None
    monkeypatch.setattr(app.subprocess, "Popen", Mock(side_effect=[child, OSError("spawn failed")]))
    with pytest.raises(OSError, match="spawn failed"):
        app.run(smoke=True)
    child.terminate.assert_called_once()
    child.wait.assert_called_once()


def test_missing_engine_report():
    # A bound, non-listening socket reserves an unavailable endpoint without touching other apps.
    with socket.socket() as stub:
        stub.bind((app.LOCAL, 0))
        missing = f"http://{app.LOCAL}:{stub.getsockname()[1]}"
        result = flight(missing, missing)
        assert result.returncode == 1
        assert "FAIL engine readiness" in result.stdout
        assert "PASS=0 FAIL=6 SKIP=0" in result.stdout


def test_live_stack_and_shutdown(monkeypatch):
    original = app.ready
    jobs = app.services(False)

    def exercise(config, children):
        original(config, children)
        engine, gateway, _ = [f"http://{app.LOCAL}:{job[2]}" for job in config]
        subprocess.run(["node", "frontend/scripts/check-stream.mjs", gateway],
                       check=True, timeout=18)
        result = flight(engine, gateway)
        assert result.returncode == 0
        assert "PASS=5 FAIL=0 SKIP=1" in result.stdout
        assert "missing circuit artifacts" in result.stdout
        strict = flight(engine, gateway, "-RequireProof")
        assert strict.returncode == 1 and "PASS=5 FAIL=1 SKIP=0" in strict.stdout
        # Only terminate the engine created by this test.
        children["engine"].terminate()
        children["engine"].wait(timeout=10)
        missing = flight(engine, gateway)
        assert missing.returncode == 1
        assert "FAIL engine readiness" in missing.stdout
        assert "PASS gateway health" in missing.stdout
        assert "FAIL gateway to engine" in missing.stdout

    monkeypatch.setattr(app, "ready", exercise)
    with pytest.raises(RuntimeError, match="engine exited unexpectedly"):
        app.run()
    app.preflight(jobs)


@pytest.mark.parametrize("production", [False, True])
def test_repeat_launch(production, monkeypatch):
    # Make readiness fail if an internal HTTP request accidentally uses a proxy.
    for key in ("no_proxy", "NO_PROXY", "npm_config_no_proxy"):
        monkeypatch.delenv(key, raising=False)
    for key in ("http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY"):
        monkeypatch.setenv(key, "http://127.0.0.1:1")
    if production:
        monkeypatch.setenv("PORT", "18080")
        monkeypatch.setenv("AI_PORT", "18081")
    jobs = app.services(production)
    command = [sys.executable, "app.py", "--smoke-test"]
    if production:
        command.append("--prod")
    result = subprocess.run(command, capture_output=True, text=True, timeout=125,
                            env={**os.environ, "PYTHONUTF8": "1"}, encoding="utf-8")
    print(result.stdout, result.stderr)
    assert result.returncode == 0
    for name, _, number, *_ in jobs:
        assert f"READY {name} http://{app.LOCAL}:{number}" in result.stdout
        assert f"STOPPED {name}" in result.stdout
    if production:
        assert "READY static UI http://127.0.0.1:18080" in result.stdout
        assert "READY vite" not in result.stdout
    app.preflight(jobs)
