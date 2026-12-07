#!/bin/sh
set -eu

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <target> <entrypoint>" >&2
  exit 1
fi

target="$1"
entrypoint="$2"
node_bin="$(node -p 'process.execPath')"

sh_quote() {
  printf '%s' "$1" | sed "s/'/'\\\\''/g"
}

quoted_node="$(sh_quote "$node_bin")"
quoted_entry="$(sh_quote "$entrypoint")"

cat > "$target" <<EOF
#!/bin/sh
set -eu

node_bin='$quoted_node'
if [ ! -x "\$node_bin" ]; then
  node_bin="\$(command -v node)"
fi

exec "\$node_bin" '$quoted_entry' "\$@"
EOF

chmod +x "$target"
