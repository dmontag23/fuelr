"""Install or remove the daily lunch check for the current macOS user."""

import argparse
import os
import plistlib
import re
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from xml.parsers.expat import ExpatError

_AGENT_LABEL = "com.github.dmontag23.fuelr.daily"
_LAUNCHCTL_SERVICE_NOT_FOUND = 113


def _daily_time(value: str) -> dict[str, int]:
    if not re.fullmatch(r"([01][0-9]|2[0-3]):[0-5][0-9]", value):
        raise argparse.ArgumentTypeError("Use a time from 00:00 to 23:59.")
    hour, minute = value.split(":")
    return {"Hour": int(hour), "Minute": int(minute)}


def _read_agent(path: Path) -> bytes | None:
    if path.is_symlink():
        raise ValueError(f"Refusing to change a symbolic link at {path}.")
    try:
        contents = path.read_bytes()
    except FileNotFoundError:
        return None
    try:
        agent = plistlib.loads(contents)
    except plistlib.InvalidFileException, ExpatError, ValueError:
        agent = None
    if isinstance(agent, dict) and agent.get("Label") == _AGENT_LABEL:
        arguments = agent.get("ProgramArguments")
        if isinstance(arguments, list) and arguments[1:] == ["-m", "fuelr.daily"]:
            return contents
    raise ValueError(f"Another file already exists at {path}. Check it first.")


def _write_agent(path: Path, contents: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=path.parent) as directory:
        temporary = Path(directory) / path.name
        temporary.write_bytes(contents)
        temporary.chmod(0o600)
        temporary.replace(path)


def _run_launchctl(*arguments: str) -> None:
    subprocess.run(["/bin/launchctl", *arguments], check=True)


def _agent_is_loaded(service: str) -> bool:
    result = subprocess.run(["/bin/launchctl", "print", service], capture_output=True)
    if result.returncode == _LAUNCHCTL_SERVICE_NOT_FOUND:
        return False
    result.check_returncode()
    return True


def _set_schedule(interval: dict[str, int] | None) -> None:
    domain = f"gui/{os.getuid()}"
    service = f"{domain}/{_AGENT_LABEL}"
    path = Path.home() / "Library" / "LaunchAgents" / f"{_AGENT_LABEL}.plist"
    previous = _read_agent(path)
    loaded = previous is not None and _agent_is_loaded(service)
    if interval is None:
        if loaded:
            _run_launchctl("bootout", service)
        if previous is not None:
            path.unlink()
        return

    # Keep the path to Python in the virtual environment. Following the
    # symbolic link would start Python without the installed fuelr package.
    contents = plistlib.dumps(
        {
            "Label": _AGENT_LABEL,
            "ProgramArguments": [os.path.abspath(sys.executable), "-m", "fuelr.daily"],
            "StartCalendarInterval": interval,
        }
    )
    if loaded and previous == contents:
        return
    _write_agent(path, contents)
    unloaded = False
    try:
        if loaded:
            _run_launchctl("bootout", service)
            unloaded = True
        _run_launchctl("bootstrap", domain, str(path))
    except OSError, subprocess.CalledProcessError:
        if previous is None:
            path.unlink(missing_ok=True)
        else:
            _write_agent(path, previous)
            if unloaded:
                _run_launchctl("bootstrap", domain, str(path))
        raise


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(required=True)
    install = commands.add_parser("install")
    install.add_argument(
        "--time",
        type=_daily_time,
        default="09:00",
        metavar="HH:MM",
        help="Local time for the daily check (default 09:00).",
    )
    commands.add_parser("uninstall").set_defaults(time=None)
    arguments = parser.parse_args(argv)
    if sys.platform != "darwin":
        print("The daily lunch check requires macOS.", file=sys.stderr)
        return 1
    try:
        _set_schedule(arguments.time)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f"Could not change the daily lunch check. {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
