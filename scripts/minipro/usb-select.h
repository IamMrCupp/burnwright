/*
 * Send minipro's one "open a programmer" call to usb-select.c.
 *
 * minipro opens the first USB ID it recognises and has no option to say
 * which. build-sidecar.sh force-includes this with `-include`, so the
 * vendored source stays as upstream wrote it. Drop both files once minipro
 * can be told which programmer to open.
 */
#ifndef BURNWRIGHT_USB_SELECT_H
#define BURNWRIGHT_USB_SELECT_H
#define libusb_open_device_with_vid_pid burnwright_open_device_with_vid_pid
#endif
