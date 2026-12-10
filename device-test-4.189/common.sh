# Shared by install.sh, digitizer.sh and rollback.sh. Not to be run directly.
# FOR A TEMPORARY TEST on a test device with kvmd 4.189-1.

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
EXPECTED_VERSION="4.189-1"

# These variables exist only to test the scripts on a fake installation
ETC="${TOUCH_ETC:-/etc}"
DEV="${TOUCH_DEV:-/dev}"
BACKUP="${TOUCH_BACKUP:-/root/kvmd-touch-backup}"
WEB="${TOUCH_WEB:-/usr/share/kvmd/web}"

OVERRIDE_FILE="$ETC/kvmd/override.d/90-touch-test.yaml"
UDEV_FILE="$ETC/udev/rules.d/99-kvmd-touch-test.rules"

die() {
	echo "STOP: $*" >&2
	exit 1
}

find_kvmd_dir() {
	if [ -n "${KVMD_DIR:-}" ]; then
		echo "$KVMD_DIR"
	else
		# From "/" so that a "kvmd" folder in the current directory is not picked up
		(cd / && PYTHONDONTWRITEBYTECODE=1 python -c 'import kvmd, os; print(os.path.dirname(kvmd.__file__))')
	fi
}

KVMD="$(find_kvmd_dir)" || die "Can't find the installed kvmd package"
[ -d "$KVMD/plugins/hid/otg" ] || die "This doesn't look like kvmd: $KVMD"
SITE="$(dirname "$KVMD")"  # The paths in the lists start with "kvmd/" (Python) or "web/" (the web interface)

target_of() {  # <path from a list>; prints where the file is on this device
	case "$1" in
		kvmd/*) echo "$SITE/$1";;
		web/*) echo "$WEB/${1#web/}";;
		*) die "Unknown path in a list: $1";;
	esac
}

sum_of() {
	sha256sum "$1" | cut -d' ' -f1
}

listed_sum() {  # <list file> <path>; prints nothing if the path isn't listed
	awk -v path="$2" '$2 == path { print $1 }' "$HERE/$1"
}

all_files() {
	awk '{ print $2 }' "$HERE/new.sha256"
}

is_added() {
	grep -qxF "$1" "$HERE/added.list"
}

# Prints: base (as in clean 4.189), new (our file), missing, or other
state_of() {
	local target sum
	target="$(target_of "$1")"
	if [ ! -e "$target" ]; then
		echo missing
		return
	fi
	sum="$(sum_of "$target")"
	if [ "$sum" = "$(listed_sum new.sha256 "$1")" ]; then
		echo new
	elif [ "$sum" = "$(listed_sum base.sha256 "$1")" ]; then
		echo base
	else
		echo other
	fi
}

check_version() {
	local version
	version="$(pacman -Q kvmd | cut -d' ' -f2)" || die "Can't get the kvmd version"
	[ "$version" = "$EXPECTED_VERSION" ] || die "kvmd is $version, these scripts are only for $EXPECTED_VERSION"
}

check_list() {  # <list file>: all the files of the list on this device have the listed sums
	local sum path bad=0
	while read -r sum path; do
		if [ ! -e "$(target_of "$path")" ] || [ "$(sum_of "$(target_of "$path")")" != "$sum" ]; then
			echo "  $path doesn't have the expected content" >&2
			bad=1
		fi
	done < "$HERE/$1"
	return $bad
}

check_writable() {  # <directory>...
	local dir probe
	for dir in "$@"; do
		probe="$dir/.touch-test-probe.$$"
		( : > "$probe" ) 2>/dev/null || die "Can't write to $dir. On PiKVM run 'rw' first (as root)"
		rm -f "$probe"
	done
}

config_is_valid() {
	# The output is hidden because the full config may contain secrets
	kvmd -m > /dev/null
}
