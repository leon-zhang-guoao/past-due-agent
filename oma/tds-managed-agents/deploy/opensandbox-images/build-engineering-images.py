#!/usr/bin/env python3
"""Build candidate images on a Linux Docker host; never start OMA workers."""

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

PROFILES = ("node", "python", "rust", "clojure", "multilang")
IMAGE_DIR = Path(__file__).resolve().parent


def run_logged(command: list[str], log_path: Path) -> int:
    with log_path.open("w") as log:
        try:
            return subprocess.run(command, stdout=log, stderr=subprocess.STDOUT).returncode
        except OSError as error:
            log.write(str(error) + "\n")
            return 127


def write_worker_example(profile: str, image: str, output: Path) -> None:
    template = IMAGE_DIR / "workers" / f"oma-engineering-{profile}" / "worker.env.example"
    text = template.read_text()
    text = re.sub(r"^OPENSANDBOX_IMAGE=.*$", f"OPENSANDBOX_IMAGE={image}", text, flags=re.MULTILINE)
    capabilities = json.loads((IMAGE_DIR / "capabilities" / f"oma-engineering-{profile}.json").read_text())
    capability_line = "OMA_IMAGE_CAPABILITIES_JSON='" + json.dumps(capabilities, ensure_ascii=False, separators=(",", ":")) + "'"
    text = re.sub(r"^OMA_IMAGE_CAPABILITIES_JSON=.*$", lambda _: capability_line, text, flags=re.MULTILINE)
    directory = output / "workers" / f"oma-engineering-{profile}"
    directory.mkdir(parents=True)
    path = directory / "worker.env.example"
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as file:
        file.write(text)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profiles", nargs="+", choices=PROFILES, default=list(PROFILES))
    parser.add_argument("--tag", default="poc-" + datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S"))
    parser.add_argument("--output", type=Path)
    parser.add_argument("--dry-run", action="store_true", help="Generate a plan/examples without contacting Docker")
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}", args.tag):
        parser.error("--tag must be a valid Docker tag")
    if len(set(args.profiles)) != len(args.profiles):
        parser.error("--profiles must not contain duplicates")
    if not args.dry_run:
        if not shutil.which("docker"):
            parser.error("Docker CLI is required")
        check = subprocess.run(
            ["docker", "info", "--format", "{{.OSType}} {{.Architecture}} {{.ServerVersion}}"],
            text=True, capture_output=True,
        )
        if check.returncode or not check.stdout.startswith("linux "):
            parser.error("A reachable Linux Docker engine is required: " + check.stderr.strip())
        print("Docker engine:", check.stdout.strip(), flush=True)

    output = (args.output or IMAGE_DIR / "reports" / args.tag).resolve()
    output.mkdir(parents=True, exist_ok=False)
    os.chmod(output, 0o700)
    report = {"tag": args.tag, "dry_run": args.dry_run, "images": []}
    failed = False
    # The build context contains Dockerfiles/common sources only, never the
    # full checkout, worker secrets, SSH keys, or operator configuration.
    with tempfile.TemporaryDirectory(prefix="oma-image-context-") as temp:
        context = Path(temp)
        materials = context / "deploy" / "opensandbox-images"
        common = materials / "common"
        common.mkdir(parents=True)
        for file in (IMAGE_DIR / "common").iterdir():
            if file.is_file() and not file.is_symlink() and file.suffix in {".sh", ".py", ".clj", ".lock", ".in"}:
                shutil.copy2(file, common / file.name)
        # Explicit source allowlist: do not include target/ or arbitrary nested files.
        rust_profile = common / "rust-baseline"
        for relative in ("Cargo.toml", "Cargo.lock", "src/lib.rs"):
            source = IMAGE_DIR / "common" / "rust-baseline" / relative
            if source.is_symlink() or not source.is_file():
                raise ValueError(f"Missing or unsafe Rust baseline source: {source}")
            destination = rust_profile / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, destination)
        for profile in args.profiles:
            dockerfile = f"oma-engineering-{profile}.Dockerfile"
            shutil.copy2(IMAGE_DIR / dockerfile, materials / dockerfile)
            image = f"oma-engineering-{profile}:{args.tag}"
            build = ["docker", "build", "--progress=plain", "-f", str(materials / dockerfile), "-t", image, str(context)]
            smoke = ["docker", "run", "--rm", "--init"]
            # JVM Clojure resolves its core artifacts on first use; the other
            # smoke profiles require no network. No provider keys are mounted.
            if profile not in {"clojure", "multilang"}:
                smoke += ["--network", "none"]
            smoke += ["--entrypoint", "/usr/local/bin/oma-engineering-smoke", image, profile]
            item = {"profile": profile, "image": image, "status": "dry-run" if args.dry_run else "pending"}
            report["images"].append(item)
            print(f"{profile}: {image}", flush=True)
            if args.dry_run:
                item.update(build_command=build, smoke_command=smoke)
                write_worker_example(profile, image, output)
            else:
                code = run_logged(build, output / f"{profile}.build.log")
                item["build_exit_code"] = code
                if code:
                    item["status"] = "build-failed"
                    failed = True
                else:
                    inspect = subprocess.run(
                        ["docker", "image", "inspect", "--format",
                         '{"id":"{{.Id}}","os":"{{.Os}}","arch":"{{.Architecture}}","size_bytes":{{.Size}}}', image],
                        text=True, capture_output=True,
                    )
                    if inspect.returncode:
                        item["status"] = "inspect-failed"
                        failed = True
                        (output / f"{profile}.inspect.log").write_text(inspect.stderr)
                    else:
                        item["artifact"] = json.loads(inspect.stdout)
                        code = run_logged(smoke, output / f"{profile}.smoke.log")
                        item["smoke_exit_code"] = code
                        item["status"] = "docker-smoke-passed" if code == 0 else "smoke-failed"
                        if code:
                            failed = True
                        else:
                            write_worker_example(profile, image, output)
            (output / "images.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
            print(f"  {item['status']}", flush=True)
    print("Report directory:", output)
    print("Worker examples still require real Environment IDs/keys. No OMA worker was started.")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
