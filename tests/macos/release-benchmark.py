#!/usr/bin/env python3
"""Run the Release benchmark in an isolated macOS app bundle."""
import json
import math
import os
from pathlib import Path
from queue import Queue
import shutil
import sqlite3
import statistics
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[2]
SIZES = (100, 1000, 10000)
events = Queue()
config = {"count": 0, "coldOnly": False}


class Receiver(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/config":
            payload = json.dumps(config).encode()
        else:
            events.put((time.monotonic(), json.loads(unquote(self.path[1:]))))
            payload = b"{}"
        self.send_response(200)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *_args):
        pass


def receive(phase):
    now, message = events.get(timeout=90)
    if message["phase"] != phase:
        raise RuntimeError(f"Expected {phase}: {message}")
    return now, message


def stats(values):
    ordered = sorted(values)
    return {
        "median": round(statistics.median(ordered), 1),
        "p95": round(ordered[math.ceil(len(ordered) * 0.95) - 1], 1),
        "max": round(ordered[-1], 1),
    }


def rss_mib(pid):
    return round(int(subprocess.check_output(["ps", "-o", "rss=", "-p", str(pid)])) / 1024, 1)


def webkit_rss():
    # WKWebView services are parented by launchd. Attribute only processes
    # created during the sample, on an otherwise idle desktop.
    rows = subprocess.check_output(["ps", "-ax", "-o", "pid=,rss=,comm="], text=True)
    entries = (line.split(maxsplit=2) for line in rows.splitlines())
    return {int(pid): int(rss) for pid, rss, name in entries if "/XPCServices/com.apple.WebKit." in name}


def stop(process):
    process.terminate()
    process.wait(timeout=10)


def fixture(path, count):
    with sqlite3.connect(path) as connection:
        connection.execute("DELETE FROM tasks")
        connection.executemany(
            "INSERT INTO tasks(id, title) VALUES (?, ?)",
            ((f"bench-{index}", f"{'Planning' if index % 2 else '复核'} {index:04d}")
             for index in range(count)),
        )


def measure(binary, database, environment):
    def start():
        begin = time.monotonic()
        process = subprocess.Popen([str(binary)], env=environment)
        try:
            ready, _ = receive("ready")
        except BaseException:
            stop(process)
            raise
        return process, (ready - begin) * 1000

    process, _ = start()
    stop(process)
    for count in SIZES:
        fixture(database, count)
        config.update(count=count, coldOnly=True)
        startups = []
        for _ in range(4):
            process, elapsed = start()
            startups.append(elapsed)
            stop(process)
        config["coldOnly"] = False
        baseline_webkit = webkit_rss()
        process, _ = start()
        try:
            _, raw = receive("benchmark")
            results = {key: stats(raw[key]) for key in ("select", "edit", "search", "intervals")}
            results["scroll_frames_over_25ms"] = sum(value > 25 for value in raw["intervals"])
            results["cold_start_ms"] = stats(startups)
            results["main_rss_mib"] = rss_mib(process.pid)
            new_webkit = {pid: rss for pid, rss in webkit_rss().items() if pid not in baseline_webkit}
            results["webkit_processes"] = len(new_webkit)
            results["app_and_new_webkit_rss_mib"] = round(results["main_rss_mib"] + sum(new_webkit.values()) / 1024, 1)
            print(json.dumps({"tasks": count, **results}, ensure_ascii=False), flush=True)
        finally:
            stop(process)


def main():
    os.chdir(ROOT)
    subprocess.run(["yarn", "build"], check=True)
    with tempfile.TemporaryDirectory(prefix="pacery-release-bench-") as temporary, \
            ThreadingHTTPServer(("127.0.0.1", 0), Receiver) as receiver:
        threading.Thread(target=receiver.serve_forever, daemon=True).start()
        directory = Path(temporary)
        identifier = "com.cyd.pacery.releasebenchmark"
        frontend = directory / "frontend"
        shutil.copytree(ROOT / "dist", frontend)
        script = Path(__file__).with_suffix(".js").read_text().replace("BENCH_PORT", str(receiver.server_port))
        (frontend / "benchmark.js").write_text(script)
        index = frontend / "index.html"
        index.write_text(index.read_text().replace("</body>", '<script src="/benchmark.js"></script></body>'))
        override = {"identifier": identifier,
                    "build": {"beforeBuildCommand": "", "frontendDist": str(frontend)}}
        target = Path(os.environ.get("PACERY_BENCH_TARGET", ROOT / "src-tauri/target/pacery-benchmark")).resolve()
        build_environment = {**os.environ, "CARGO_TARGET_DIR": str(target)}
        subprocess.run(["./node_modules/.bin/tauri", "build", "--ci", "--bundles", "app",
                        "--config", json.dumps(override), "--", "--locked"], env=build_environment, check=True)
        binary = target / "release/bundle/macos/Pacery.app/Contents/MacOS/pacery"
        home = directory / "home"
        home.mkdir()
        environment = {**os.environ, "HOME": str(home), "CFFIXED_USER_HOME": str(home)}
        database = home / "Library/Application Support" / identifier / "pacery.sqlite3"
        measure(binary, database, environment)


if __name__ == "__main__":
    main()
