// The one read-only script each refresh runs on the server, sent on ssh's stdin to `sh -s`.
// It must never print command lines (args, cmdline, docker's Command) or environments: they can
// hold secrets. Only short names (comm, the exe file name, container names) leave the server.
// A command the server lacks ends its section with 127; the other sections still arrive.
export const PROBE = `LC_ALL=C; export LC_ALL
PATH="$PATH:/usr/sbin:/sbin:/usr/local/bin:/snap/bin:/opt/homebrew/bin"
if command -v timeout >/dev/null 2>&1; then
  limit() { timeout 5 "$@"; }
elif command -v perl >/dev/null 2>&1; then
  limit() { perl -e 'alarm shift; exec @ARGV or exit 127' 5 "$@"; }
else
  limit() { "$@"; }
fi
run() {
  name=$1; shift
  printf '\\n@@begin %s\\n' "$name"
  limit "$@" 2>/dev/null
  printf '\\n@@end %s %s\\n' "$name" "$?"
}
containers() {
  run docker docker ps -a --format '{{.Names}}\\t{{.State}}\\t{{.Status}}\\t{{.Ports}}'
}
cpu() {
  printf '\\n@@begin %s\\n' "$1"
  cut -d' ' -f1 /proc/uptime
  cat /proc/[0-9]*/stat 2>/dev/null | awk '{ p = $1; sub(/^.*\\) /, ""); print p, $12, $13, $20 }'
  printf '\\n@@end %s %s\\n' "$1" "$?"
}
interpreters() {
  printf '\\n@@begin exe\\n'
  for p in $(ps -eo pid=,comm= | awk '$2 == "MainThread" { print $1 }'); do
    e=$(readlink "/proc/$p/exe" 2>/dev/null) && printf '%s %s\\n' "$p" "\${e##*/}"
  done
  printf '\\n@@end exe 0\\n'
}
linux() {
  run tick getconf CLK_TCK
  cpu cpu1
  run ss ss -H -tlnp
  containers
  run df df -P -B1 -l -x tmpfs -x devtmpfs -x overlay -x squashfs -x efivarfs
  run mem grep -E '^(MemTotal|MemAvailable|SwapTotal|SwapFree):' /proc/meminfo
  run load cat /proc/loadavg
  run cores nproc
  run uptime cat /proc/uptime
  interpreters
  sleep 1
  cpu cpu2
  run ps ps -eo pid=,ppid=,rss=,etimes=,comm=
}
macos() {
  run netstat netstat -anW -p tcp
  run lsof lsof -nP -iTCP -sTCP:LISTEN -F pcn
  containers
  run df df -P -k /System/Volumes/Data
  run memsize sysctl -n hw.memsize
  run vmstat vm_stat
  run swap sysctl -n vm.swapusage
  run load sysctl -n vm.loadavg
  run cores sysctl -n hw.ncpu
  run boot sysctl -n kern.boottime
  run now date +%s
  run ps ps -axo pid=,ppid=,rss=,pcpu=,etime=,ucomm=
}
main() {
  run os uname -s
  run self echo "$$"
  case $(uname -s) in
    Darwin) macos ;;
    *) linux ;;
  esac
}
main </dev/null
`
