import os
import plistlib
import subprocess
import sys
from pathlib import Path
from unittest.mock import Mock, call

import pytest

from fuelr import schedule

LABEL = "com.github.dmontag23.fuelr.daily"
DOMAIN = f"gui/{os.getuid()}"
SERVICE = f"{DOMAIN}/{LABEL}"


@pytest.fixture(autouse=True)
def launchctl(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Mock:
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(sys, "platform", "darwin")
    run = Mock(return_value=subprocess.CompletedProcess([], 0))
    monkeypatch.setattr(subprocess, "run", run)
    return run


@pytest.fixture
def agent_path(tmp_path: Path) -> Path:
    return tmp_path / "Library" / "LaunchAgents" / f"{LABEL}.plist"


def test_daily_check_uses_the_virtual_environment(
    agent_path: Path, launchctl: Mock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    python = tmp_path / "Food & Drink" / "bin" / "python"
    python.parent.mkdir(parents=True)
    python.symlink_to(sys.executable)
    monkeypatch.setattr(sys, "executable", str(python))
    monkeypatch.chdir(tmp_path)

    assert schedule.main(["install"]) == 0
    assert plistlib.loads(agent_path.read_bytes()) == {
        "Label": LABEL,
        "ProgramArguments": [str(python), "-m", "fuelr.daily"],
        "StartCalendarInterval": {"Hour": 9, "Minute": 0},
    }
    launchctl.assert_called_once_with(
        ["/bin/launchctl", "bootstrap", DOMAIN, str(agent_path)], check=True
    )


def test_reinstall_change_time_and_remove(agent_path: Path, launchctl: Mock) -> None:
    assert schedule.main(["install"]) == 0
    assert schedule.main(["install"]) == 0
    assert schedule.main(["install", "--time", "00:05"]) == 0
    assert plistlib.loads(agent_path.read_bytes())["StartCalendarInterval"] == {
        "Hour": 0,
        "Minute": 5,
    }
    assert schedule.main(["uninstall"]) == 0
    assert not agent_path.exists()
    assert schedule.main(["uninstall"]) == 0
    bootstrap = call(
        ["/bin/launchctl", "bootstrap", DOMAIN, str(agent_path)], check=True
    )
    bootout = call(["/bin/launchctl", "bootout", SERVICE], check=True)
    status = call(["/bin/launchctl", "print", SERVICE], capture_output=True)
    assert launchctl.call_args_list == [
        bootstrap,
        status,
        status,
        bootout,
        bootstrap,
        status,
        bootout,
    ]


def test_reinstall_when_the_job_was_unloaded(agent_path: Path, launchctl: Mock) -> None:
    assert schedule.main(["install"]) == 0
    launchctl.side_effect = [subprocess.CompletedProcess([], 113), None]
    assert schedule.main(["install"]) == 0
    launchctl.assert_called_with(
        ["/bin/launchctl", "bootstrap", DOMAIN, str(agent_path)], check=True
    )


def test_failed_status_check_keeps_the_job(agent_path: Path, launchctl: Mock) -> None:
    assert schedule.main(["install"]) == 0
    before = agent_path.read_bytes()
    launchctl.return_value = subprocess.CompletedProcess(["launchctl", "print"], 125)
    assert schedule.main(["uninstall"]) == 1
    assert agent_path.read_bytes() == before


def test_mac_only(launchctl: Mock, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    assert schedule.main(["install"]) == 1
    launchctl.assert_not_called()


@pytest.mark.parametrize("time", ["24:00", "09:60", "9:00", "noon"])
def test_invalid_time_leaves_the_schedule_alone(
    time: str, agent_path: Path, launchctl: Mock
) -> None:
    with pytest.raises(SystemExit) as error:
        schedule.main(["install", "--time", time])
    assert error.value.code == 2
    assert not agent_path.exists()
    launchctl.assert_not_called()


def test_unrelated_agent_is_left_alone(agent_path: Path, launchctl: Mock) -> None:
    agent_path.parent.mkdir(parents=True)
    unrelated = plistlib.dumps({"Label": LABEL, "ProgramArguments": ["/bin/true"]})
    agent_path.write_bytes(unrelated)
    assert schedule.main(["install"]) == 1
    assert schedule.main(["uninstall"]) == 1
    assert agent_path.read_bytes() == unrelated
    launchctl.assert_not_called()


def test_broken_link_is_left_alone(agent_path: Path, launchctl: Mock) -> None:
    agent_path.parent.mkdir(parents=True)
    agent_path.symlink_to("another.plist")
    assert schedule.main(["install"]) == 1
    assert schedule.main(["uninstall"]) == 1
    assert agent_path.is_symlink()
    launchctl.assert_not_called()


def test_failed_install_does_not_leave_a_job_for_next_login(
    agent_path: Path, launchctl: Mock
) -> None:
    launchctl.side_effect = subprocess.CalledProcessError(5, "launchctl")
    assert schedule.main(["install"]) == 1
    assert not agent_path.exists()


def test_failed_time_change_restores_the_previous_job(
    agent_path: Path, launchctl: Mock
) -> None:
    assert schedule.main(["install"]) == 0
    before = agent_path.read_bytes()
    launchctl.side_effect = [
        subprocess.CompletedProcess([], 0),
        None,
        subprocess.CalledProcessError(5, "launchctl"),
        None,
    ]
    assert schedule.main(["install", "--time", "14:15"]) == 1
    assert agent_path.read_bytes() == before
    bootstrap = call(
        ["/bin/launchctl", "bootstrap", DOMAIN, str(agent_path)], check=True
    )
    assert launchctl.call_args_list[-2:] == [bootstrap, bootstrap]
