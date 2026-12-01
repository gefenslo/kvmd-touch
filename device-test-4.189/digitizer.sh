#!/bin/bash
# Sets the digitizer config in two steps. Needs install.sh first. Doesn't restart anything.
#   ./digitizer.sh off          disabled
#   ./digitizer.sh gadget       show the touchscreen on USB, kvmd doesn't write to it yet
#   ./digitizer.sh on hidgN     let kvmd write to the new device /dev/hidgN

source "$(dirname "$0")/common.sh"

MODE="${1:-}"
HIDG="${2:-}"

case "$MODE" in
	off) start=false;;
	gadget) start=true;;
	on) start=true;;
	*) die "Usage: $0 off | gadget | on hidgN";;
esac

check_version
for file in $(all_files); do
	[ "$(state_of "$file")" = new ] || die "The touch files are not installed ($file). Run install.sh first"
done
[ -e "$OVERRIDE_FILE" ] || die "$OVERRIDE_FILE is missing. Run rollback.sh and install again"

if [ "$MODE" = on ]; then
	[[ "$HIDG" =~ ^hidg[0-9]+$ ]] || die "Give the new device name, for example: $0 on hidg3"
	[ -e "$DEV/$HIDG" ] || die "$DEV/$HIDG doesn't exist. Run '$0 gadget' and reboot first"
	# Writing touch reports into the keyboard or a mouse would send garbage to the phone
	for used in kvmd-hid-keyboard kvmd-hid-mouse kvmd-hid-mouse-alt; do
		if [ -e "$DEV/$used" ] && [ "$(readlink -f "$DEV/$used")" = "$(readlink -f "$DEV/$HIDG")" ]; then
			die "$HIDG is already used by $used. Nothing was changed"
		fi
	done
fi

check_writable "$ETC/kvmd/override.d" "$ETC/udev/rules.d"

saved="$(mktemp)"
cp "$OVERRIDE_FILE" "$saved"

{
	printf '%s\n' \
		"# Temporary touch test. Managed by the touch test scripts" \
		"otg:" \
		"    devices:" \
		"        hid:" \
		"            digitizer:" \
		"                start: $start"
	if [ "$MODE" = on ]; then
		printf '%s\n' \
			"kvmd:" \
			"    hid:" \
			"        digitizer:" \
			"            device: /dev/kvmd-hid-digitizer"
	fi
} > "$OVERRIDE_FILE"

if ! config_is_valid; then
	cp "$saved" "$OVERRIDE_FILE"
	rm -f "$saved"
	die "The new config is invalid. The previous one was restored"
fi
rm -f "$saved"

if [ "$MODE" = on ]; then
	echo "KERNEL==\"$HIDG\", GROUP=\"kvmd\", SYMLINK+=\"kvmd-hid-digitizer\"" > "$UDEV_FILE"
else
	rm -f "$UDEV_FILE"
fi

echo "Digitizer config: $MODE. Nothing was restarted yet."
echo "Next: run 'ro', then 'reboot'."
if [ "$MODE" = gadget ]; then
	echo "After the reboot run 'ls -l /dev/hidg* /dev/kvmd-hid*' and find the NEW hidg device."
fi
