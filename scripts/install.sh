#!/usr/bin/env bash

set -euo pipefail

usage() {
  printf '%s\n' 'Usage: install.sh [--version VERSION] [--archive-dir DIR] [--non-interactive] [--no-modify-path] [--no-autostart] [--uninstall]'
}

fail() {
  printf 'device-mcp installer: %s\n' "$*" >&2
  exit 1
}

fetch_asset() {
  local name=$1
  if [[ -n "$archive_dir" ]]; then
    cp -- "$archive_dir/$name" "$stage/$name" || fail "Could not read $archive_dir/$name."
  elif command -v curl >/dev/null 2>&1; then
    curl --proto '=https' --proto-redir '=https' -fsSL -o "$stage/$name" "$base/$name" ||
      fail "Could not download $name. If releases aren’t public, use --archive-dir with local release files."
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$stage/$name" "$base/$name" ||
      fail "Could not download $name. If releases aren’t public, use --archive-dir with local release files."
  else
    fail 'Downloading requires curl or wget. Install one, or use --archive-dir with local release files.'
  fi
}

cleanup() {
  local status=$?
  trap - EXIT
  if [[ -n "$stage" && -d "$stage/app" ]]; then
    if [[ "$created_link" == true && -L "$link" && "$(readlink "$link" 2>/dev/null || true)" == "$executable" ]]; then
      rm -f -- "$link" || status=1
    fi
    if [[ -d "$stage/previous" ]] && { [[ -e "$app" || -L "$app" ]] || ! mv -- "$stage/previous" "$app"; }; then
      printf 'Could not restore the executable. The previous installation is in %s/previous\n' "$stage" >&2
      stage=
      status=1
    fi
  fi
  if [[ -n "$stage" ]]; then
    rm -rf -- "$stage" || status=1
  fi
  if ! rmdir -- "$lock" 2>/dev/null; then
    printf 'Could not remove the installer lock: %s\n' "$lock" >&2
    status=1
  fi
  exit "$status"
}

main() {
  local version=latest archive_dir= no_path=false no_modify_path=false uninstall=false non_interactive=false no_autostart=false
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --version|--archive-dir)
        [[ $# -ge 2 && -n "$2" && "$2" != --* ]] || fail "Missing value for $1."
        if [[ "$1" == --version ]]; then version=$2; else archive_dir=$2; fi
        shift 2
        ;;
      --no-path) no_path=true; no_modify_path=true; shift ;;
      --no-modify-path) no_modify_path=true; shift ;;
      --non-interactive) non_interactive=true; shift ;;
      --no-autostart) no_autostart=true; shift ;;
      --uninstall) uninstall=true; shift ;;
      -h|--help) usage; return ;;
      *) usage >&2; fail "Unknown option: $1." ;;
    esac
  done

  local version_pattern='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$'
  local release_url=https://github.com/Jounaidayoub/device-mcp/releases
  local base="$release_url/latest/download"
  if [[ "$version" != latest ]]; then
    version=${version#v}
    [[ "$version" =~ $version_pattern ]] || fail 'Expected a version such as v0.1.0 or latest.'
    base="$release_url/download/v$version"
  fi

  local root="${XDG_DATA_HOME:-$HOME/.local/share}/device-mcp"
  local app="$root/app" lock="$root/.install-lock"
  local bin="$HOME/.local/bin" stage= created_link=false
  local executable="$app/device-mcp" link="$bin/device-mcp"
  [[ "$root" == /* && "$bin" == /* ]] || fail 'HOME and XDG_DATA_HOME must be absolute paths.'
  local owns_link=false
  if [[ -L "$link" && "$(readlink "$link")" == "$executable" ]]; then owns_link=true; fi
  if [[ "$uninstall" == true && ! -e "$root" ]]; then
    if [[ "$owns_link" == true ]]; then rm -- "$link"; fi
    printf '%s\n' 'Device MCP is not installed at the selected location.'
    return
  fi
  umask 077
  mkdir -p -- "$root"
  mkdir -- "$lock" || fail "Another installer may be running. If none is running, remove the empty lock directory: $lock"
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' HUP TERM
  [[ ! -L "$app" && ! -L "$executable" && ( ! -e "$app" || -f "$executable" ) ]] ||
    fail "The installation path is occupied: $app."

  if [[ "$uninstall" == true ]]; then
    if [[ -f "$executable" ]]; then
      local autostart_help
      if autostart_help=$("$executable" autostart --help 2>/dev/null); then
        local disable=(autostart disable)
        if [[ "$autostart_help" == *--keep-preference* ]]; then disable+=(--keep-preference); fi
        "$executable" "${disable[@]}"
        "$executable" stop
      else
        printf '%s\n' 'Could not check login startup with the installed CLI. Remove any startup entry for this installation before the next login.' >&2
      fi
      rm -f -- "$executable" "$app/photon_rs_bg.wasm"
      rmdir -- "$app" 2>/dev/null || true
    fi
    if [[ "$owns_link" == true ]]; then rm -- "$link"; fi
    printf '%s\n' 'Device MCP removed. Saved configuration and device registration were kept.'
    exit 0
  fi
  if [[ "$no_path" == false && "$owns_link" == false && ( -e "$link" || -L "$link" ) ]]; then
    fail "$link already exists. Move it yourself or install with --no-path."
  fi
  if [[ -d "$app" && -n "$(find "$app" ! -path "$app" ! -path "$executable" ! -path "$app/photon_rs_bg.wasm" -print)" ]]; then
    fail "$app contains files this installer does not manage."
  fi

  local platform architecture target archive binary asset expected actual
  case "$(uname -s)" in
    Linux) platform=linux ;;
    Darwin) platform=darwin ;;
    *) fail 'This installer supports Linux and macOS. On Windows use install.ps1.' ;;
  esac
  case "$(uname -m)" in
    x86_64|amd64) architecture=x64 ;;
    aarch64|arm64) architecture=arm64 ;;
    *) fail 'This release supports only x64 and arm64.' ;;
  esac
  command -v tar >/dev/null 2>&1 || fail 'Install tar to unpack the release archive.'
  if ! command -v sha256sum >/dev/null 2>&1 && ! command -v shasum >/dev/null 2>&1; then
    fail 'SHA-256 verification requires sha256sum or shasum.'
  fi
  target="device-mcp-$platform-$architecture"
  archive="$target.tar.gz"
  binary="$target"
  stage=$(mktemp -d "$root/.stage.XXXXXXXX")
  mkdir -- "$stage/app"
  fetch_asset SHA256SUMS.txt
  asset=$archive
  if [[ -n "$archive_dir" ]]; then
    if [[ ! -e "$archive_dir/$archive" && ! -L "$archive_dir/$archive" && -f "$archive_dir/$binary" ]]; then
      asset=$binary
    fi
  elif ! awk -v name="$archive" '{ sub(/\r$/, "") } $2 == name || $2 == "*" name { found = 1 } END { exit !found }' "$stage/SHA256SUMS.txt"; then
    asset=$binary
  fi
  expected=$(awk -v name="$asset" '
    { sub(/\r$/, "") }
    $2 == name || $2 == "*" name { count++; hash = $1 }
    END {
      if (count != 1 || length(hash) != 64 || hash !~ /^[[:xdigit:]]+$/) exit 1
      print tolower(hash)
    }' "$stage/SHA256SUMS.txt") || fail "Missing, duplicate, or invalid checksum for $asset."
  fetch_asset "$asset"
  if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum < "$stage/$asset") || fail "Could not compute checksum for $asset."
  elif command -v shasum >/dev/null 2>&1; then
    actual=$(shasum -a 256 < "$stage/$asset") || fail "Could not compute checksum for $asset."
  else
    fail 'SHA-256 verification requires sha256sum or shasum.'
  fi
  [[ "${actual%% *}" == "$expected" ]] || fail "Incorrect checksum for $asset."
  if [[ "$asset" == "$archive" ]]; then
    local entries
    entries=$(tar -tzf "$stage/$archive")
    case "$entries" in
      device-mcp|$'device-mcp\nphoton_rs_bg.wasm'|$'photon_rs_bg.wasm\ndevice-mcp') ;;
      *) fail "Unexpected contents in $archive." ;;
    esac
    tar -xOzf "$stage/$archive" device-mcp > "$stage/app/device-mcp"
    if [[ "$entries" == *photon_rs_bg.wasm* ]]; then
      tar -xOzf "$stage/$archive" photon_rs_bg.wasm > "$stage/app/photon_rs_bg.wasm"
      [[ -s "$stage/app/photon_rs_bg.wasm" ]] || fail "Empty WASM file in $archive."
    fi
  else
    mv -- "$stage/$binary" "$stage/app/device-mcp"
  fi
  chmod u+x "$stage/app/device-mcp"
  if ! actual=$("$stage/app/device-mcp" --version 2>&1); then
    case "$actual" in
      *libicu*"not found"*) fail "The release needs an ICU runtime library: $actual. Install the matching libicu package." ;;
      *GLIBC_*"not found"*) fail "The release needs a newer GNU C Library: $actual. Use a supported distribution or a compatible release." ;;
      *) fail "Packaged device-mcp could not run: $actual" ;;
    esac
  fi
  [[ "$actual" =~ $version_pattern && ( "$version" == latest || "$actual" == "$version" ) ]] ||
    fail 'Packaged device-mcp failed its version check.'

  local updating=false was_running=false status running_pattern='"running"[[:space:]]*:[[:space:]]*true[[:space:]]*[,}]'
  if [[ -x "$executable" ]]; then updating=true; fi
  if [[ -x "$executable" ]] && "$executable" autostart --help >/dev/null 2>&1; then
    "$stage/app/device-mcp" autostart --help >/dev/null 2>&1 ||
      fail 'Uninstall the existing daemon version before installing a release without daemon support.'
    status=$("$executable" status)
    if [[ "$status" =~ $running_pattern ]]; then was_running=true; fi
  fi
  if [[ "$no_path" == false && "$owns_link" == false ]]; then
    mkdir -p -- "$bin"
    ln -s -- "$executable" "$link"
    created_link=true
  fi
  if [[ -x "$executable" ]] && "$executable" autostart --help >/dev/null 2>&1; then
    "$executable" stop
  fi
  if [[ -d "$app" ]]; then mv -- "$app" "$stage/previous"; fi
  mv -- "$stage/app" "$app"

  printf 'Installed device-mcp %s to %s\n' "$actual" "$app"
  if [[ "$no_autostart" == true ]] && "$executable" autostart --help >/dev/null 2>&1; then
    "$executable" autostart disable ||
      printf '%s\n' 'Could not apply --no-autostart. Disable login startup manually with the installed CLI.' >&2
  fi
  local path_updated=false path_was_present=false shell_name shell_file path_line next=connect
  if [[ ":$PATH:" == *":$bin:"* ]]; then path_was_present=true; fi
  if [[ "$no_modify_path" == false && "$non_interactive" == false && "${CI:-}" == "" && -t 1 && "${DEVICE_MCP_NO_MODIFY_PATH:-}" != 1 ]]; then
    shell_name=${SHELL:-}
    shell_name=${shell_name##*/}
    case "$shell_name" in
      bash)
        if [[ -e "$HOME/.bash_profile" ]]; then shell_file="$HOME/.bash_profile"; else shell_file="$HOME/.bashrc"; fi
        path_line='case ":$PATH:" in *:"$HOME/.local/bin":*) ;; *) export PATH="$HOME/.local/bin:$PATH" ;; esac'
        ;;
      zsh) shell_file="$HOME/.zshrc"; path_line='case ":$PATH:" in *:"$HOME/.local/bin":*) ;; *) export PATH="$HOME/.local/bin:$PATH" ;; esac' ;;
      fish) shell_file="$HOME/.config/fish/config.fish"; path_line='fish_add_path -m "$HOME/.local/bin"' ;;
      *) shell_file= ;;
    esac
    if [[ -n "$shell_file" ]]; then
      if mkdir -p -- "$(dirname "$shell_file")"; then
        if [[ -f "$shell_file" ]] && grep -Fqx -- "$path_line" "$shell_file"; then
          path_updated=true
        elif [[ ! -e "$shell_file" || -w "$shell_file" ]]; then
          if printf '\n%s\n' "$path_line" >> "$shell_file"; then
            path_updated=true
          else
            printf 'Could not update %s; use the printed PATH command for this shell.\n' "$shell_file" >&2
          fi
        else
          printf 'Could not update %s; it is not writable.\n' "$shell_file" >&2
        fi
      else
        printf 'Could not create the directory for %s; use the printed PATH command for this shell.\n' "$shell_file" >&2
      fi
    fi
  fi
  if ! "$executable" autostart --help >/dev/null 2>&1; then
    next=run
  elif [[ "$was_running" == true ]]; then
    next=start
  elif [[ "$updating" == true ]]; then
    next=status
  fi
  if [[ "$no_path" == false && ":$PATH:" != *":$bin:"* ]]; then
    PATH="$bin:$PATH"
    export PATH
  fi
  if [[ "$no_modify_path" == true && "$no_path" == false ]]; then
    printf 'PATH was not changed. For this shell run: export PATH=%q:"$PATH"\n' "$bin"
  elif [[ "$no_path" == true ]]; then
    printf 'Use the installed executable directly: %q\n' "$executable"
  elif [[ "$path_updated" == true ]]; then
    printf 'PATH startup is configured in %s for future shells. Run %q now.\n' "$shell_file" "$executable"
  elif [[ "$path_updated" == false && "$path_was_present" == false ]]; then
    printf 'Open a new shell, or run: export PATH=%q:"$PATH"\n' "$bin"
  fi
  local answer=Y
  if [[ "$uninstall" == false && "$updating" == false && "$non_interactive" == false && "${CI:-}" == "" && -t 1 && -r /dev/tty && -w /dev/tty ]]; then
    if [[ "$platform" == linux ]] && ! command -v flock >/dev/null 2>&1; then
      printf '%s\n' 'Installed, but connection needs util-linux flock. Install it with your package manager (for Ubuntu: sudo apt install util-linux), then connect with the command below.' >&2
      printf 'Next: %q connect\n' "$executable"
      exit 0
    fi
    exec 3<>/dev/tty
    printf 'Connect this device now? [Y/n] ' >&3
    IFS= read -r -t 300 answer <&3 || answer=n
    exec 3>&-
    if [[ ! "$answer" =~ ^([Yy]|[Yy][Ee][Ss])?$ ]]; then
      printf 'Installed. Connect later with: %q connect\n' "$executable"
      exit 0
    fi
    printf 'Starting device connection from %s\n' "$PWD"
    if [[ "$no_autostart" == true ]]; then
      "$executable" connect --no-autostart
    else
      "$executable" connect
    fi
    exit $?
  fi
  if [[ "$was_running" == true ]]; then
    if "$executable" start; then
      next=status
    else
      printf '%s\n' 'Could not resume the previously running daemon. Start it with the command below.' >&2
    fi
  fi
  printf 'Next: %q %s\n' "$executable" "$next"
  exit 0
}

main "$@" </dev/null
