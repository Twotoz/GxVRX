<div align="center">

  <img src="images/logo.png" alt="GxVRX" width="560" />

  <p><strong>Open-source analog FPV for Goggles2 and Goggles3</strong></p>
  <p>Community-built tools, developed in the open. The goal: analog video on both goggles.</p>

  <p>
    <img src="https://img.shields.io/badge/Goggles2-root%20ADB-57c27a" alt="Goggles2: root ADB" />
    <img src="https://img.shields.io/badge/Analog-in%20development-f5b545" alt="Analog: in development" />
    <img src="https://img.shields.io/badge/Goggles3-not%20started-a2a9b2" alt="Goggles3: not started" />
    <img src="https://img.shields.io/badge/tool-firmware%20V01.05%20only-3269c5" alt="Tool works on firmware V01.05 only" />
    <a href="https://twotoz.github.io/GxVRX/"><img src="https://img.shields.io/badge/Web%20tool-Online-3269c5?style=flat" alt="Web tool online" /></a>
  </p>

</div>

---

## Status

| Model | Analog | Root ADB |
| --- | --- | --- |
| Goggles2 | Not yet | Yes (firmware V01.05) |
| Goggles3 | Not started | No |
| Goggles N3 | Not yet | Session only (firmware 01.00.0900) |

Active development is on the Goggles2. There is no Goggles3 on hand yet, so that work has not begun.

## Tools

The root ADB tools run in the browser over USB, with no server and no account. The Goggles2 tool works only on firmware V01.05. The N3 tool gives root ADB for one boot on firmware 01.00.0900; nothing it does survives a power cycle. What carries over between the models, and what does not, is in [Goggles N3: what carries over](docs/n3.md).

DJI’s official updater does not detect the Goggles 2 while root ADB is enabled. We have not yet confirmed how to update the firmware after enabling root ADB, or whether root ADB can be kept through an update.

## Safety

**Only use these tools if you accept the risk of bricking your goggles. This CAN break your goggles.** Your warranty may be void. Do not fly while testing.

This project is not affiliated with DJI and does not use or distribute any DJI firmware. The software is provided as is, without warranty of any kind.

## Documentation

- [USB modes, drivers and firmware updates](docs/usb-modes-and-drivers.md): USB modes, driver requirements, and the current firmware update status.
- [Goggles N3: what carries over](docs/n3.md): the N3 root vector, its firmware gate, and the evidence behind the tool.

## Contribute

Findings, documentation and code are all welcome. Open an issue or send a pull request. The Goggles3 is unexplored: every bit of information helps.
