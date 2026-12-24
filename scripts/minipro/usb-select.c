/*
 * Pick which programmer minipro opens. Part of burnwright, linked into both
 * sidecars; see usb-select.h and docs/minipro-sidecar.md.
 *
 * BURNWRIGHT_USB_DEVICE=<vid>:<pid>@<port>
 *   Open that device and no other. When it isn't there minipro finds no
 *   programmer, even with another one plugged in: an erase must not land on
 *   a programmer nobody picked. A value that doesn't match anything, however
 *   malformed, opens nothing.
 *   Unset or empty: minipro behaves as upstream wrote it.
 *
 * BURNWRIGHT_USB_LIST=1
 *   Print the programmers on USB and exit before minipro starts. Nothing is
 *   opened. First line "burnwright-usb 1", then one "<vid>:<pid>@<port>" a
 *   line, in the order minipro looks for them.
 *
 * <port> is libusb's bus number and port chain ("2-1.4"): where the device is
 * plugged in, so two programmers with the same ID stay apart.
 */
#include <libusb.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define ID_SIZE 64
#define MAX_PORTS 7 /* the USB 3 spec's limit on depth */

/* The IDs usb_nix.c opens, in its order. */
static const struct {
	uint16_t vid, pid;
} known[] = {
	{ 0x04d8, 0xe11c }, /* TL866A/CS */
	{ 0xa466, 0x0a53 }, /* TL866II+, T48, T56 */
	{ 0xa466, 0x1a86 }, /* T76 */
};

/* Write `dev`'s "<vid>:<pid>@<port>" into `id`. Returns 0 if it can't. */
static int device_id(libusb_device *dev, uint16_t vid, uint16_t pid,
		     char id[ID_SIZE])
{
	struct libusb_device_descriptor desc;
	uint8_t ports[MAX_PORTS];

	if (libusb_get_device_descriptor(dev, &desc) < 0 ||
	    desc.idVendor != vid || desc.idProduct != pid)
		return 0;
	int count = libusb_get_port_numbers(dev, ports, MAX_PORTS);
	if (count <= 0)
		return 0;
	int at = snprintf(id, ID_SIZE, "%04x:%04x@%u", vid, pid,
			  libusb_get_bus_number(dev));
	for (int i = 0; i < count; i++)
		at += snprintf(id + at, ID_SIZE - at, "%c%u", i ? '.' : '-',
			       ports[i]);
	return 1;
}

libusb_device_handle *burnwright_open_device_with_vid_pid(libusb_context *ctx,
							  uint16_t vid,
							  uint16_t pid)
{
	const char *want = getenv("BURNWRIGHT_USB_DEVICE");
	if (!want || !*want)
		return libusb_open_device_with_vid_pid(ctx, vid, pid);

	libusb_device **devs;
	libusb_device_handle *handle = NULL;
	char id[ID_SIZE];
	ssize_t count = libusb_get_device_list(ctx, &devs);
	if (count < 0)
		return NULL;
	for (ssize_t i = 0; i < count; i++) {
		if (device_id(devs[i], vid, pid, id) && !strcmp(id, want)) {
			if (libusb_open(devs[i], &handle) < 0)
				handle = NULL;
			break;
		}
	}
	libusb_free_device_list(devs, 1);
	return handle;
}

/* Runs before main(), so minipro's own argument handling never sees a list. */
__attribute__((constructor)) static void list_programmers(void)
{
	const char *list = getenv("BURNWRIGHT_USB_LIST");
	if (!list || strcmp(list, "1"))
		return;

	libusb_device **devs;
	char id[ID_SIZE];
	if (libusb_init(NULL) < 0)
		_Exit(1);
	ssize_t count = libusb_get_device_list(NULL, &devs);
	if (count < 0)
		_Exit(1);
	puts("burnwright-usb 1");
	for (size_t k = 0; k < sizeof(known) / sizeof(known[0]); k++)
		for (ssize_t i = 0; i < count; i++)
			if (device_id(devs[i], known[k].vid, known[k].pid, id))
				puts(id);
	libusb_free_device_list(devs, 1);
	libusb_exit(NULL);
	_Exit(fflush(stdout) ? 1 : 0);
}
