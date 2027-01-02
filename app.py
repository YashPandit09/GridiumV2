"""Supervise the local Gridium lab. Never install dependencies or clear ports."""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import time
from urllib.parse import urlsplit
from urllib.request import build_opener, ProxyHandler

ROOT = Path(__file__).resolve().parent
LOCAL = "127.0.0.1"
HTTP = build_opener(ProxyHandler({}))


def port(key, default):
    raw = os.environ.get(key, str(default))
    if not raw.isascii() or not raw.isdigit() or not 1 <= int(raw) <= 65535:
        raise ValueError(f"{key} must be an integer from 1 to 65535")
    return int(raw)


def hosted_demo(env):
    """Build a protected single-writer demo profile from provider settings."""
    origin = env.get("GRIDIUM_DEMO_ORIGIN") or env.get("RENDER_EXTERNAL_URL")
    if not origin and env.get("RAILWAY_PUBLIC_DOMAIN"):
        origin = "https://" + env["RAILWAY_PUBLIC_DOMAIN"]
    parsed = urlsplit(origin or "")
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username is not None
            or origin != "https://" + parsed.netloc or any(c in origin for c in " ,\\*")):
        raise ValueError("Provide the exact public HTTPS origin in GRIDIUM_DEMO_ORIGIN")
    if not env.get("DATABASE_URL") or len(env.get("ENGINE_SHARED_SECRET", "")) < 32:
        raise ValueError("Hosted demo needs private PostgreSQL and a strong engine service key")
    return dict(AUTH_REQUIRED="1", REQUIRE_STORAGE="1", ALLOWED_ORIGINS=origin,
                GRIDIUM_PUBLIC_DEMO="1", GRIDIUM_JOURNAL="/data/engine.sqlite",
                ENABLE_ONLINE_LEARNING="0")


def services(prod):
    ai = port("AI_PORT", 8001)
    gateway = port("PORT", 8000)
    host = LOCAL
    if prod and (os.getenv("RENDER") or os.getenv("IS_RENDER") or os.getenv("GRIDIUM_HOSTED_DEMO") == "1"):
        # The hosted gateway must accept external connections. The engine stays local.
        host = "0.0.0.0"  # nosec B104
    node = shutil.which("node")
    if not node or not (ROOT / "backend/node_modules/express").is_dir():
        raise RuntimeError("Install Node and run npm ci --prefix backend first")
    if prod and not (ROOT / "frontend/dist/index.html").is_file():
        raise RuntimeError("Missing static UI. Run npm run build --prefix frontend first")
    engine_url = f"http://{LOCAL}:{ai}"
    gateway_url = f"http://{LOCAL}:{gateway}"
    jobs = [
        ("engine", LOCAL, ai, "ai-engine",
         [sys.executable, "-m", "uvicorn", "main:app", "--host", LOCAL, "--port", str(ai)], {}),
        ("gateway", host, gateway, "backend", [node, "index.js"],
         dict(PORT=str(gateway), GATEWAY_HOST=host, AI_ENGINE_URL=engine_url,
              SERVE_STATIC=str(prod).lower(), NODE_ENV="production" if prod else "development")),
    ]
    if not prod:
        vite = "node_modules/vite/bin/vite.js"
        if not (ROOT / "frontend" / vite).is_file():
            raise RuntimeError("Run npm ci --prefix frontend first")
        ui = port("FRONTEND_PORT", 5173)
        jobs.append(("vite", LOCAL, ui, "frontend",
                     [node, vite, "--host", LOCAL, "--port", str(ui), "--strictPort"],
                     dict(VITE_SOCKET_URL=gateway_url, VITE_GATEWAY_URL=gateway_url)))
    return jobs


def preflight(jobs):
    seen = set()
    for name, host, number, *_ in jobs:
        if number in seen:
            raise RuntimeError(f"{name} port {number} duplicates another service")
        seen.add(number)
        with socket.socket() as probe:
            if os.name == "nt":
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            else:
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind((host, number))
                probe.listen()
            except OSError as exc:
                raise RuntimeError(
                    f"{name} cannot bind {host}:{number}. Check the listener or select a "
                    "different port. No existing process was stopped."
                ) from exc


def check_children(children):
    for name, child in children.items():
        if child.poll() is not None:
            raise RuntimeError(f"{name} exited unexpectedly (code {child.returncode})")


def ready(jobs, children, timeout=90):
    deadline = time.monotonic() + timeout
    for name, _, number, *_ in jobs:
        url = f"http://{LOCAL}:{number}"
        for route in (["/health"] if name == "engine" else
                      (["/health"] if os.getenv("AUTH_REQUIRED") == "1" else ["/health", "/market-state"]) if name == "gateway" else ["/"]):
            while True:
                check_children(children)
                try:
                    with HTTP.open(url + route, timeout=2) as response:
                        if route == "/":
                            valid = b'id="root"' in response.read()
                        else:
                            data = json.load(response)
                            if route == "/market-state":
                                valid = "spotPrice" in data
                            else:
                                valid = data.get("status") == "ok" and name in data
                                if name == "engine":
                                    valid = valid and data.get("step", 0) > 0
                        if valid:
                            break
                except (OSError, ValueError):
                    pass  # cold start, retry only within the shared deadline
                if time.monotonic() >= deadline:
                    raise RuntimeError(f"{name} failed readiness at {url}{route}")
                time.sleep(0.25)
        print(f"READY {name} {url}", flush=True)
    if len(jobs) == 2:
        with HTTP.open(url + "/", timeout=5) as response:
            if b'id="root"' not in response.read():
                raise RuntimeError("Missing static UI at gateway")
        print(f"READY static UI {url}", flush=True)
    check_children(children)


def stop(children):
    for name, child in reversed(list(children.items())):
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=6)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        print(f"STOPPED {name}", flush=True)


@contextmanager
def running(prod=False):
    jobs = services(prod)
    preflight(jobs)
    children = {}
    try:
        for name, _, _, directory, command, env in jobs:
            children[name] = subprocess.Popen(
                command, cwd=ROOT / directory, env={**os.environ, **env, "PYTHONUTF8": "1"}
            )
        ready(jobs, children)
        yield jobs, children
    finally:
        stop(children)


def run(prod=False, smoke=False):
    with running(prod) as (_, children):
        print("Gridium experimental lab ready. Press Ctrl+C to stop.", flush=True)
        while not smoke:
            check_children(children)
            time.sleep(0.5)


def interrupt(*_):
    raise KeyboardInterrupt


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prod", action="store_true", help="serve a prebuilt UI through the gateway")
    parser.add_argument("--smoke-test", action="store_true", help="stop immediately after readiness")
    args = parser.parse_args()
    signal.signal(signal.SIGTERM, interrupt)
    try:
        if os.getenv("GRIDIUM_HOSTED_DEMO") == "1":
            if not args.prod:
                raise ValueError("Hosted demo requires --prod")
            os.environ.update(hosted_demo(os.environ))
        run(args.prod or bool((os.getenv("RENDER") or os.getenv("IS_RENDER"))), args.smoke_test)
    except KeyboardInterrupt:
        sys.exit(130)
    except (RuntimeError, ValueError, OSError) as error:
        sys.exit(f"Gridium startup or service failure: {error}")
