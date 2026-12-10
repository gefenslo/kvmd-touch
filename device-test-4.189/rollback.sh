#!/bin/bash
# Removes the touch config and restores the original files from the backup.
# Safe to run again. Keeps the backup. Doesn't restart anything.

source "$(dirname "$0")/common.sh"

check_version  # After a package update the backup must not be copied over the new files
[ -d "$BACKUP" ] || die "There is no backup at $BACKUP"
(cd "$BACKUP" && sha256sum --quiet -c "$HERE/base.sha256") || die "The backup is not correct. Nothing was changed"

# Don't overwrite a file which somebody else has changed since the install
for file in $(all_files); do
	state="$(state_of "$file")"
	if is_added "$file"; then
		[ "$state" = new ] || [ "$state" = missing ] || die "$file was changed by someone. Nothing was changed"
	else
		[ "$state" = new ] || [ "$state" = base ] || die "$file is '$state', not ours. Nothing was changed"
	fi
done

check_writable "$KVMD" "$KVMD/apps/otg/hid" "$KVMD/plugins/hid/otg" "$WEB/share/js/kvm" "$ETC/kvmd/override.d" "$ETC/udev/rules.d"

rm -f "$OVERRIDE_FILE" "$UDEV_FILE"

for file in $(all_files); do
	target="$(target_of "$file")"
	rm -f "$target.touch-tmp"
	if is_added "$file"; then
		rm -f "$target"
	else
		cp -p "$BACKUP/$file" "$target.touch-tmp"
		mv "$target.touch-tmp" "$target"
		touch "$target"  # A new time makes Python recompile instead of using a cached file
	fi
done

check_list base.sha256
config_is_valid || die "The files are restored, but 'kvmd -m' fails. DON'T REBOOT before you know why"

echo "ROLLED BACK to the original files. The backup is kept at $BACKUP"
echo "Next: run 'ro', then 'reboot', then check video, keyboard, mouse and the web interface."
echo "The browser may keep the old web files: reload the page with Ctrl+F5."
