# USB modes, drivers and firmware updates

The goggles have two USB modes. Which one you are in decides what the tools on this site and the manufacturer's updater can do.

| Mode | USB product ID | Interfaces | Root ADB |
| --- | --- | --- | --- |
| Normal | `0x0020` | network, mass storage, five vendor interfaces (3 to 7) | off |
| Diagnostic | `0x0021` | a camera and one ADB interface | on |

The marker file `/data/enable_uvc` picks the mode at boot: if it exists, the goggles start in diagnostic mode. **Enable root ADB** creates the file, **Return to stock mode** removes it and reboots.

## Each tool needs its own driver

On Windows, the browser tool and the official updater do not work with the same driver on interface 4. You cannot use both at the same time without switching.

| Tool | Interface | Driver it needs |
| --- | --- | --- |
| Enable root ADB (this site, normal mode) | 4 | WinUSB, set with [Zadig](https://zadig.akeo.ie/) |
| Verify ADB interface, Return to stock mode (this site, diagnostic mode) | ADB interface | WinUSB |
| Official updater (normal mode) | 4 | the driver its own installer put there |

In diagnostic mode the goggles are not visible to the official updater at all, whatever driver is loaded.

### Switching to the browser tool

1. Put the goggles in normal mode and connect them.
2. In Zadig, enable **Options > List All Devices** and select the interface with USB ID `2CA3 0020` and interface `04`.
3. Choose **WinUSB** and click **Replace Driver**.
4. Unplug the USB cable and plug it back in.

### Switching back to the official updater

The updater needs its own driver back on interface 4. On Windows, open **Device Manager**, find interface 4 of the goggles (it is named after the driver, for example "BULK Interface (Interface 4)"), open **Properties > Driver** and use **Roll Back Driver**. If that is not available, run the updater's driver installer again.

The result should match the other vendor interfaces: all of interfaces 3 to 7 on the same libusb-win32 driver. Windows keeps a log of driver changes in `C:\Windows\INF\setupapi.dev.log`, which shows exactly when which driver was put on the device.

The updater will not see the goggles until interface 4 has its driver again, and the browser tool cannot open interface 4 while it has. Check which driver is loaded before looking for other causes.

## Updating the firmware and keeping root ADB

These steps are the intended procedure. The outcome of step 3 has not been confirmed on hardware yet.

1. Connect the goggles and charge them. The updater refuses to run on a low battery.
2. Switch interface 4 back to the updater's driver (see above) and update with the official updater.
3. After the goggles reboot, check which USB mode they come up in:
   - `0x0021` with an ADB interface: the marker file survived the update and root ADB is still on. Confirm it with **Verify ADB interface**.
   - `0x0020` without ADB: the file is gone. Downgrade to firmware V01.05 with the official updater, switch interface 4 to WinUSB, and run **Enable root ADB** again.

Why the file is expected to survive: on the goggles, `/data` lives on its own `userdata` partition, separate from the system partitions an update replaces. Whether the updater also erases that partition, and whether the new firmware still honours the file, is not verified.

**Enable root ADB only works on firmware V01.05.** On any newer version the procedure is not available, so after an update the only way back is a downgrade.

## Known pitfalls

- **Do not press Connect in diagnostic mode.** Older versions of this site sent a firmware command to the ADB interface there, which silenced the ADB daemon until the interface was reopened. Connect now sends nothing in that mode.
- **Close adb before using the browser tool.** A running adb server keeps the ADB interface open, so the browser cannot claim it. Stop it with `adb kill-server`.
- **Firmware and the network name are only readable in normal mode.** The status tiles stay empty in diagnostic mode; that is expected.
