#!/bin/bash
# Copies the touch files over an installed kvmd 4.189-1, with a backup.
#   ./install.sh check   only checks, changes nothing
#   ./install.sh apply   installs, with the digitizer DISABLED. Doesn't restart anything

source "$(dirname "$0")/common.sh"

MODE="${1:-}"
[ "$MODE" = check ] || [ "$MODE" = apply ] || die "Usage: $0 check|apply"

echo "kvmd is installed in: $KVMD"
check_version

# The payload must be complete and unchanged
(cd "$HERE/payload" && sha256sum --quiet -c "$HERE/new.sha256") || die "The files in payload/ are damaged"

problems=0
installed=0
total=0
for file in $(all_files); do
	total=$((total + 1))
	state="$(state_of "$file")"
	if [ "$state" = new ]; then
		installed=$((installed + 1))
	fi
	if is_added "$file"; then
		expected=missing
	else
		expected=base
	fi
	if [ "$state" != "$expected" ]; then
		echo "  $file: expected '$expected', found '$state'"
		problems=$((problems + 1))
	fi
done

if [ "$installed" = "$total" ]; then
	echo "Already installed. Nothing to do."
	exit 0
fi
[ "$problems" = 0 ] || die "$problems file(s) don't match clean 4.189. Nothing was changed. Send this output to the developer"
[ ! -e "$OVERRIDE_FILE" ] || die "$OVERRIDE_FILE already exists"
[ ! -e "$UDEV_FILE" ] || die "$UDEV_FILE already exists"
config_is_valid || die "The current config is already invalid ('kvmd -m' fails), before any change"

echo "Check passed: all $total files match what is expected on clean 4.189."
if [ "$MODE" = check ]; then
	echo "Nothing was changed."
	exit 0
fi

[ ! -e "$BACKUP" ] || die "The backup $BACKUP already exists. Don't delete it before you know what it is"
check_writable "$KVMD" "$KVMD/apps/otg/hid" "$KVMD/plugins/hid/otg" "$WEB/share/js/kvm" "$ETC/kvmd/override.d" "$(dirname "$BACKUP")"

# 1. Back up and verify the backup, before touching anything
for file in $(all_files); do
	if ! is_added "$file"; then
		mkdir -p "$BACKUP/$(dirname "$file")"
		cp -p "$(target_of "$file")" "$BACKUP/$file"
	fi
done
(cd "$BACKUP" && sha256sum --quiet -c "$HERE/base.sha256") || die "The backup is not correct. Nothing was changed"
echo "Backup: $BACKUP"

# 2. From here on, any failure restores the original files
restore_on_failure() {
	trap - EXIT
	echo "INSTALL FAILED, restoring the original files..." >&2
	if bash "$HERE/rollback.sh"; then
		echo "Restored." >&2
	else
		echo "!!! The automatic restore failed. DON'T REBOOT. Backup: $BACKUP" >&2
	fi
	exit 1
}
trap restore_on_failure EXIT

# The digitizer must be disabled before anything can restart: it is enabled by default in the code
printf '%s\n' \
	"# Temporary touch test. Managed by the touch test scripts" \
	"otg:" \
	"    devices:" \
	"        hid:" \
	"            digitizer:" \
	"                start: false" \
	> "$OVERRIDE_FILE"

for file in $(all_files); do
	target="$(target_of "$file")"
	cp "$HERE/payload/$file" "$target.touch-tmp"
	chmod 644 "$target.touch-tmp"
	mv "$target.touch-tmp" "$target"
done

check_list new.sha256
(cd / && PYTHONDONTWRITEBYTECODE=1 python -c 'import kvmd.apps.otg, kvmd.apps.kvmd.api.hid, kvmd.plugins.hid.otg')
config_is_valid

trap - EXIT
echo
echo "INSTALLED, with the digitizer DISABLED. Nothing was restarted yet."
echo "Next: run 'ro', then 'reboot', then check video, keyboard, mouse and the web interface."
echo "The browser may keep the old web files: reload the page with Ctrl+F5."
