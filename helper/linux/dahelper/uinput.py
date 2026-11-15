"""A virtual absolute pointer through /dev/uinput, for real clicks on Wayland.

Needs write access to /dev/uinput (the "input" group, or the seat ACL on most distros).
The compositor maps the device's 0..ABS_MAX range onto the whole desktop.
"""
import fcntl
import os
import struct
import time

EV_SYN, EV_KEY, EV_ABS = 0x00, 0x01, 0x03
SYN_REPORT, BTN_LEFT, ABS_X, ABS_Y = 0, 0x110, 0x00, 0x01
UI_SET_EVBIT, UI_SET_KEYBIT, UI_SET_ABSBIT = 0x40045564, 0x40045565, 0x40045567
UI_DEV_CREATE, UI_DEV_DESTROY = 0x5501, 0x5502
ABS_MAX = 65535
ABS_CNT = 64
UINPUT_MAX_NAME_SIZE = 80


def available():
    return os.access("/dev/uinput", os.W_OK)


class AbsolutePointer:
    def __init__(self):
        self.fd = os.open("/dev/uinput", os.O_WRONLY | os.O_NONBLOCK)
        fcntl.ioctl(self.fd, UI_SET_EVBIT, EV_KEY)
        fcntl.ioctl(self.fd, UI_SET_EVBIT, EV_ABS)
        fcntl.ioctl(self.fd, UI_SET_EVBIT, EV_SYN)
        fcntl.ioctl(self.fd, UI_SET_KEYBIT, BTN_LEFT)
        fcntl.ioctl(self.fd, UI_SET_ABSBIT, ABS_X)
        fcntl.ioctl(self.fd, UI_SET_ABSBIT, ABS_Y)
        absmax = [0] * ABS_CNT
        absmax[ABS_X] = absmax[ABS_Y] = ABS_MAX
        zeros = [0] * ABS_CNT
        # struct uinput_user_dev: name, input_id (bustype, vendor, product, version), ff_effects_max, 4 abs arrays
        device = struct.pack(f"{UINPUT_MAX_NAME_SIZE}sHHHHi{ABS_CNT}i{ABS_CNT}i{ABS_CNT}i{ABS_CNT}i",
                             b"Dashlane Assistor pointer", 0x06, 0x1, 0x1, 1, 0, *absmax, *zeros, *zeros, *zeros)
        os.write(self.fd, device)
        fcntl.ioctl(self.fd, UI_DEV_CREATE)
        time.sleep(0.5)  # let the compositor pick up the new device

    def _emit(self, ev_type, code, value):
        now = time.time()
        os.write(self.fd, struct.pack("llHHi", int(now), int(now % 1 * 1e6), ev_type, code, value))

    def move(self, x, y, screen):
        """Move to (x, y) in desktop coordinates; screen is the desktop rect {x, y, width, height}."""
        ax = round((x - screen["x"]) * ABS_MAX / max(screen["width"], 1))
        ay = round((y - screen["y"]) * ABS_MAX / max(screen["height"], 1))
        self._emit(EV_ABS, ABS_X, max(0, min(ABS_MAX, ax)))
        self._emit(EV_ABS, ABS_Y, max(0, min(ABS_MAX, ay)))
        self._emit(EV_SYN, SYN_REPORT, 0)

    def click(self):
        self._emit(EV_KEY, BTN_LEFT, 1)
        self._emit(EV_SYN, SYN_REPORT, 0)
        time.sleep(0.03)
        self._emit(EV_KEY, BTN_LEFT, 0)
        self._emit(EV_SYN, SYN_REPORT, 0)

    def close(self):
        fcntl.ioctl(self.fd, UI_DEV_DESTROY)
        os.close(self.fd)
