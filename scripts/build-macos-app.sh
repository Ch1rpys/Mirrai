#!/bin/bash
set -euo pipefail

# ─── Mirrai macOS App Builder ────────────────────────────────────────────────
# Builds a self-contained Mirrai.app with embedded Node.js and PostgreSQL,
# then packages it into a .dmg for distribution.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BUILD_DIR="$PROJECT_DIR/build-macos"
APP_NAME="Mirrai"
APP_BUNDLE="$BUILD_DIR/$APP_NAME.app"
CONTENTS="$APP_BUNDLE/Contents"
RESOURCES="$CONTENTS/Resources"
NODE_VERSION="24.22.1"

log() { echo "==> $*"; }
die() { echo "ERROR: $*" >&2; exit 1; }

# The local adapter runtime (B9.1): a standalone Python plus the MLX packages
# inside Resources. Set SKIP_ADAPTER_RUNTIME=1 to build the app without it;
# ADAPTER_RUNTIME_MIRROR=cn installs the packages from the aliyun mirror.
SKIP_ADAPTER_RUNTIME="${SKIP_ADAPTER_RUNTIME:-0}"
ADAPTER_RUNTIME_MIRROR="${ADAPTER_RUNTIME_MIRROR:-global}"
case "$ADAPTER_RUNTIME_MIRROR" in
  global|cn) ;;
  *) die "Unknown ADAPTER_RUNTIME_MIRROR: $ADAPTER_RUNTIME_MIRROR (use global or cn)." ;;
esac

# ─── The architecture of this machine ─────────────────────────────────────────
#
# It was written down — arm64 — so building on an Intel Mac produced an
# app with the Apple Silicon Node inside it, and the app did not start
# on the machine it was built on (and neither would it on any Intel
# Mac).
#
# The machine says which it is.
MACHINE_ARCH="$(uname -m)"
case "$MACHINE_ARCH" in
  arm64|aarch64) NODE_ARCH="arm64" ;;
  x86_64|amd64) NODE_ARCH="x64" ;;
  *) die "Mirrai is not built for this architecture: $MACHINE_ARCH" ;;
esac
log "Building for ${NODE_ARCH} (this machine is ${MACHINE_ARCH})."

DMG_NAME="Mirrai-macOS-${NODE_ARCH}"
NODE_TARBALL="node-v${NODE_VERSION}-darwin-${NODE_ARCH}.tar.gz"
NODE_URL="https://nodejs.org/dist/v${NODE_VERSION}/${NODE_TARBALL}"

# ─── The checksum of the Node.js archive ──────────────────────────────────────
#
# The archive is downloaded and then shipped inside the app, so what it
# contains ends up on the user's own machine.
#
# It was not checked at all: the download went straight into the app.
# So a changed or substituted archive stopped the build nowhere — it
# was built, packaged and handed out.
#
# The checksum is pinned per architecture, because the two builds are
# two different files. It comes from the Node.js project's own
# SHASUMS256.txt.
case "$NODE_ARCH" in
  arm64) NODE_SHA256="89c682593d76cd44233fa53b1563264e7de9cbb189cad169135c5b4fadfbc0a7" ;;
  x64) NODE_SHA256="d132557e7ee2b85af08b0c8c34338e65c6430f2238d01f727728ef42dc83b035" ;;
  *) die "No pinned checksum for Node.js on ${NODE_ARCH}" ;;
esac

# The SHA-256 of a file, on either kind of machine.
#
# macOS has `shasum` and no `sha256sum`; Linux has `sha256sum` and
# maybe no `shasum`. So both are tried.
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

# ─── Preflight checks ───────────────────────────────────────────────────────
log "Checking prerequisites..."

command -v brew >/dev/null 2>&1 || die "Homebrew is required. Install from https://brew.sh"

PG_PREFIX="$(brew --prefix postgresql@16 2>/dev/null || true)"
if [ -z "$PG_PREFIX" ] || [ ! -d "$PG_PREFIX" ]; then
  log "PostgreSQL 16 not found. Installing via Homebrew..."
  brew install postgresql@16
  PG_PREFIX="$(brew --prefix postgresql@16)"
fi

[ -d "$PG_PREFIX/bin" ] || die "PostgreSQL binaries not found at $PG_PREFIX/bin"
log "Using PostgreSQL from: $PG_PREFIX"

# ─── Clean previous build ───────────────────────────────────────────────────
log "Cleaning previous build..."
rm -rf "$BUILD_DIR"
mkdir -p "$CONTENTS/MacOS" "$RESOURCES"

# ─── Step 1: Build the project ───────────────────────────────────────────────
log "Building Mirrai project..."
cd "$PROJECT_DIR"
# Use the pnpm version pinned in package.json "packageManager" (via corepack),
# so lockfile overrides stay compatible across machines
corepack enable pnpm 2>/dev/null || true
corepack pnpm install --frozen-lockfile
# Drop packages that are no longer in the dependency tree. pnpm keeps them in
# .pnpm/, and a stale copy of an uninstalled dependency (wechaty and its
# transitive deps, for example) would otherwise be shipped inside the app.
corepack pnpm prune
corepack pnpm build

# ─── Step 2: Download Node.js ────────────────────────────────────────────────
log "Downloading Node.js v${NODE_VERSION} (${NODE_ARCH})..."
NODE_TMP="$BUILD_DIR/node-tmp"
mkdir -p "$NODE_TMP"

if [ ! -f "$BUILD_DIR/$NODE_TARBALL" ]; then
  curl -fSL "$NODE_URL" -o "$BUILD_DIR/$NODE_TARBALL"
fi

# The archive is checked before it is unpacked.
#
# A changed or substituted download stops the build here, rather than
# being shipped inside somebody's app.
log "Checking the Node.js archive..."
NODE_ACTUAL_SHA256="$(sha256_of "$BUILD_DIR/$NODE_TARBALL")"
if [ "$NODE_ACTUAL_SHA256" != "$NODE_SHA256" ]; then
  die "The Node.js archive does not match the pinned checksum.
  expected: $NODE_SHA256
  actual:   $NODE_ACTUAL_SHA256"
fi
log "Node.js archive verified (sha256 $NODE_ACTUAL_SHA256)."

tar -xzf "$BUILD_DIR/$NODE_TARBALL" -C "$NODE_TMP" --strip-components=1

mkdir -p "$RESOURCES/node/bin"
cp "$NODE_TMP/bin/node" "$RESOURCES/node/bin/node"
chmod +x "$RESOURCES/node/bin/node"
log "Node.js binary ready."

# ─── Step 3: Copy PostgreSQL ─────────────────────────────────────────────────
log "Copying PostgreSQL binaries..."
PG_DEST="$RESOURCES/pgsql"
mkdir -p "$PG_DEST/bin" "$PG_DEST/lib" "$PG_DEST/share"

# The PostgreSQL half of the bundle.
#
# It is a script of its own because every failure in here used to be
# swallowed: the build went on, the .dmg was made, and the app failed
# on the user's own machine — at first launch, with a message about a
# missing file and nothing to connect it to the build.
bash "$SCRIPT_DIR/macos/copy-postgres-files.sh" "$PG_PREFIX" "$PG_DEST"

# ─── Step 3b: Bundle ALL Homebrew dependencies (recursive) ──────────────────
log "Collecting all Homebrew library dependencies..."

collect_homebrew_deps() {
  otool -L "$1" 2>/dev/null | awk '{print $1}' | grep -E "^/opt/homebrew|^/usr/local/(opt|Cellar)" || true
}

# Copies a directory's binaries and the libraries they need into itself, so
# that the bundle carries no path back to the build machine.
#
# It is used for PostgreSQL and for Redis, which have the same shape: the
# executables in `bin/`, the libraries in `lib/`, and the library paths
# rewritten to `@executable_path/../lib/…` and `@loader_path/…`.
bundle_binaries() {
  local dest="$1"

  # Iteratively resolve until no new deps are found
  local PREV_COUNT=0
  for round in 1 2 3 4 5; do
    local ALL_FILES=("$dest/bin/"* "$dest/lib/"*.dylib)
    local DEPS=""
    for f in "${ALL_FILES[@]}"; do
      [ -f "$f" ] || continue
      DEPS="$DEPS $(collect_homebrew_deps "$f")"
    done

    local COPIED=0
    for dep in $(echo "$DEPS" | tr ' ' '\n' | sort -u); do
      [ -f "$dep" ] || continue
      libname=$(basename "$dep")
      if [ ! -f "$dest/lib/$libname" ]; then
        cp "$dep" "$dest/lib/"
        chmod +w "$dest/lib/$libname"
        COPIED=$((COPIED + 1))
        log "  Round $round: copied $libname"
      fi
    done

    local CUR_COUNT=$(ls "$dest/lib/"*.dylib 2>/dev/null | wc -l)
    [ "$CUR_COUNT" -eq "$PREV_COUNT" ] && break
    PREV_COUNT=$CUR_COUNT
  done

  # ─── Fix ALL library paths ────────────────────────────────────────────────
  log "Fixing library paths (binaries)..."
  for bin in "$dest/bin/"*; do
    [ -f "$bin" ] || continue
    for lib in $(otool -L "$bin" 2>/dev/null | awk '{print $1}' | grep -E "^/opt/homebrew|^/usr/local/(opt|Cellar)"); do
      libname=$(basename "$lib")
      # The failure is fatal.
      #
      # A binary that still points at Homebrew does not run on any other
      # machine — and the failure was swallowed, so the build produced a
      # bundle that could not start and said nothing about it.
      install_name_tool -change "$lib" "@executable_path/../lib/$libname" "$bin" || {
        log "ERROR: Could not fix the library path of $(basename "$bin")."
        return 1
      }
    done
  done

  log "Fixing library paths (dylibs)..."
  for dylib in "$dest/lib/"*.dylib; do
    [ -f "$dylib" ] || continue
    libname=$(basename "$dylib")
    install_name_tool -id "@loader_path/$libname" "$dylib" || {
      log "ERROR: Could not set the identity of $(basename "$dylib")."
      return 1
    }
    for dep in $(otool -L "$dylib" 2>/dev/null | awk '{print $1}' | grep -E "^/opt/homebrew|^/usr/local/(opt|Cellar)"); do
      depname=$(basename "$dep")
      install_name_tool -change "$dep" "@loader_path/$depname" "$dylib" || {
        log "ERROR: Could not fix the library path of $(basename "$dylib")."
        return 1
      }
    done
  done

  # Verify no Homebrew paths remain
  log "Verifying library paths..."
  local REMAINING=$(for f in "$dest/bin/"* "$dest/lib/"*.dylib; do otool -L "$f" 2>/dev/null; done | grep -E "^\s+/opt/homebrew|^\s+/usr/local/(opt|Cellar)" || true)
  if [ -n "$REMAINING" ]; then
    # A path that is still pointing at Homebrew is a binary that will not
    # run on the user's machine. The build used to warn about it and
    # carry on — and the bundle was shipped broken.
    log "ERROR: Some Homebrew paths are still unresolved:"
    echo "$REMAINING"
    return 1
  else
    log "All library paths resolved."
  fi

  # Re-sign all modified binaries (install_name_tool invalidates adhoc signatures)
  log "Re-signing binaries..."
  for f in "$dest/bin/"* "$dest/lib/"*.dylib; do
    [ -f "$f" ] || continue
    # Only a Mach-O binary can be signed — a script in the folder would
    # fail, and it does not need signing.
    file "$f" | grep -q "Mach-O" || continue
    # The failure is fatal.
    #
    # An unsigned binary does not run on an Apple Silicon Mac — and the
    # failure was swallowed, so the build produced a bundle that macOS
    # refused to open.
    codesign --force --sign - "$f" || {
      log "ERROR: Could not sign $(basename "$f")."
      return 1
    }
  done
}

bundle_binaries "$PG_DEST"

# ─── Step 3c: ICU data ─────────────────────────────────────────────────────
# The ICU data library is loaded with dlopen rather than linked, so the
# dependency walk above never sees it. The data library's major version must
# match the libicuuc/libicui18n that were just copied: a Homebrew PostgreSQL
# bottle can be built against a newer icu4c than the default `icu4c` formula
# (16.16 linked 79 while `brew --prefix icu4c` was 78), and copying whatever
# `icu4c` happens to be installed produces an app that cannot start.
rm -f "$PG_DEST"/lib/libicudata.*.dylib
for icuuc in "$PG_DEST"/lib/libicuuc.*.dylib; do
  [ -f "$icuuc" ] || continue
  icuver=$(basename "$icuuc" | sed -E 's/^libicuuc\.([0-9]+)\.dylib$/\1/')
  [ -n "$icuver" ] || continue
  data_found=""
  for prefix in \
    "$(brew --prefix "icu4c@$icuver" 2>/dev/null || true)" \
    "$(brew --prefix icu4c 2>/dev/null || true)" \
    "/opt/homebrew/opt/icu4c@$icuver" \
    "/opt/homebrew/opt/icu4c" \
    "/usr/local/opt/icu4c@$icuver" \
    "/usr/local/opt/icu4c"; do
    [ -n "$prefix" ] || continue
    for f in "$prefix/lib/libicudata.$icuver"*.dylib "$prefix/lib/libicudata.$icuver.dylib"; do
      [ -f "$f" ] || continue
      data_found="$f"
      break 2
    done
  done
  [ -n "$data_found" ] || die "ICU data for libicuuc.$icuver was not found."
  target="$PG_DEST/lib/libicudata.$icuver.dylib"
  if [ ! -f "$target" ]; then
    cp "$data_found" "$target"
    chmod +w "$target"
    log "Copied ICU data ($icuver): $(basename "$data_found")"
  fi
done

log "PostgreSQL binaries ready."

# ─── Step 3d: Redis ────────────────────────────────────────────────────────
# The rate limiter and the scheduler lock live in Redis, so a person who
# installs Mirrai has to end up with one. Bundling it here is what makes
# that true: the app finds this binary and starts it itself, and the
# person never has to install, download or configure anything.
#
# The same shape as PostgreSQL — the executables in `bin/`, the libraries
# in `lib/` — so the server looks for it in the same place.
log "Copying Redis binaries..."
REDIS_PREFIX="$(brew --prefix redis 2>/dev/null || true)"
if [ -z "$REDIS_PREFIX" ] || [ ! -d "$REDIS_PREFIX/bin" ]; then
  log "Redis not found. Installing via Homebrew..."
  brew install redis
  REDIS_PREFIX="$(brew --prefix redis)"
fi

REDIS_DEST="$RESOURCES/redis"
mkdir -p "$REDIS_DEST/bin" "$REDIS_DEST/lib"

for bin in redis-server redis-cli; do
  if [ -f "$REDIS_PREFIX/bin/$bin" ]; then
    cp "$REDIS_PREFIX/bin/$bin" "$REDIS_DEST/bin/"
    chmod +x "$REDIS_DEST/bin/$bin"
  else
    log "Warning: $bin not found, skipping"
  fi
done

[ -f "$REDIS_DEST/bin/redis-server" ] || die "redis-server not found at $REDIS_PREFIX/bin"

bundle_binaries "$REDIS_DEST"

log "Redis binaries ready."

# ─── Step 4: Assemble app code ───────────────────────────────────────────────
log "Copying application code..."
APP_DEST="$RESOURCES/app"
mkdir -p "$APP_DEST"

cp -R "$PROJECT_DIR/dist" "$APP_DEST/"
cp -R "$PROJECT_DIR/drizzle" "$APP_DEST/"
# The templates that ship with the app. Without them the template
# library is empty and "try it out with a sandbox character" is
# impossible.
mkdir -p "$APP_DEST/server/templates"
cp -R "$PROJECT_DIR/server/templates/builtin" "$APP_DEST/server/templates/"
# The skill engine: the prompts the distillation reads at run time, and
# the Python collectors it drives.
#
# They were never shipped, so in the installed app every distillation
# stage failed with "Prompt not found" and the collectors were spawned
# in a directory that did not exist.
cp -R "$PROJECT_DIR/skill-engine" "$APP_DEST/skill-engine"
# The migration runner. The start script runs it out of the bundle, and
# it was not there — so the hand-written data migrations never ran on
# an installed app.
mkdir -p "$APP_DEST/scripts"
cp "$PROJECT_DIR/scripts/migrate.mjs" "$APP_DEST/scripts/migrate.mjs"
cp "$PROJECT_DIR/package.json" "$APP_DEST/"
cp "$PROJECT_DIR/drizzle.config.ts" "$APP_DEST/"

# Copy node_modules (full — the esbuild bundle uses --packages=external
# so runtime imports like vite, drizzle-kit etc. must be resolvable)
# pnpm's layout is symlink-based, so tar is used instead of cp: it preserves
# the links and keeps the .pnpm store in place. The IDE settings that some
# packages ship (.vscode, .idea) are excluded — they are never needed at
# runtime and some of them are not copyable.
log "Copying node_modules (this may take a moment)..."
tar -cf - -C "$PROJECT_DIR" \
    --exclude='.vscode' --exclude='.idea' \
    node_modules | tar -xf - -C "$APP_DEST"

# ─── Step 5: Info.plist ──────────────────────────────────────────────────────
log "Writing Info.plist..."
cp "$SCRIPT_DIR/macos/Info.plist" "$CONTENTS/Info.plist"

# The version comes from the package file — the one place it is written
# down.
#
# The plist carried its own copy, and it was a different one: the
# bundle said "1.0.0" while the package file said "1.3.0" and the
# installer said "1.3.0". So the two desktop builds disagreed about
# which release they were.
APP_VERSION_NUM="$("$RESOURCES/node/bin/node" -p "require('$PROJECT_DIR/package.json').version" 2>/dev/null || echo "")"
if [ -n "$APP_VERSION_NUM" ]; then
  # The two version keys: the one the shop shows and the one the
  # system compares builds by.
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $APP_VERSION_NUM" "$CONTENTS/Info.plist" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Set :CFBundleVersion $APP_VERSION_NUM" "$CONTENTS/Info.plist" 2>/dev/null || true
fi

# ─── Step 6: Launcher + start script ─────────────────────────────────────────
log "Writing launcher and start scripts..."
# The launcher, the start script and the .env reader.
#
# They are copied by a script of their own, so that the test can build
# the same bundle the build builds — and run it.
#
# The .env reader was left out of the bundle once, and the app died on
# every launch after the first: `source "$SCRIPT_DIR/load-env.sh"`
# failed, and the start script runs with `set -e`, so it ended there.
# The first launch worked (there is no .env yet, so the block is
# skipped) and **every launch after it died** with "No such file or
# directory". Nothing in the build noticed, because the build only
# copies files.
bash "$SCRIPT_DIR/macos/copy-start-scripts.sh" "$SCRIPT_DIR/macos" "$RESOURCES"

# ─── Step 6a: the menu bar launcher ─────────────────────────────────────────
#
# Since C8.8 the executable is not `launcher.sh` (which opened
# Terminal.app). It is `MirraiMenu.swift`: a menu bar agent that runs
# `start.sh` as a child, keeps its output in a log file, offers
# open / logs / quit in the menu, and answers ⌥⌘M. It is not in the Dock.
#
# `swiftc` ships with the Xcode command line tools the build already
# needs. The `-parse-as-library` flag is required by Swift 6: the
# program's entry point is `@main`, and without the flag the compiler
# treats the file as a script and refuses the attribute (the manual's
# command from when this item was written predates that rule — see the
# progress file's deviation).
log "Compiling the menu bar launcher..."
command -v swiftc >/dev/null 2>&1 || die "swiftc is required for the menu bar launcher. Install the Xcode command line tools: xcode-select --install"
swiftc -parse-as-library "$SCRIPT_DIR/macos/MirraiMenu.swift" -o "$CONTENTS/MacOS/Mirrai" || die "The menu bar launcher failed to compile."
chmod +x "$CONTENTS/MacOS/Mirrai"

# ─── Step 6b: Local adapter runtime (B9.1) ──────────────────────────────────
# The adapter's CPU training and local serving need a Python with MLX (the
# Apple Silicon route), and a fresh Mac has neither. The release carries its
# own inside Resources: a standalone Python, the pinned packages and the
# training/serving scripts. The start script reads runtime.json and points
# the app at them; nothing is added to PATH.
#
# Resources is also the right side of the bundle for signing: the step below
# signs the bundle as a whole with --deep, so the nested Python is covered.
if [ "$SKIP_ADAPTER_RUNTIME" = "1" ]; then
  log "Skipping the local adapter runtime (SKIP_ADAPTER_RUNTIME=1)."
elif [ "$NODE_ARCH" != "arm64" ]; then
  # MLX and the runtime's uv/Python are Apple Silicon binaries. An Intel build
  # cannot run them, so it is shipped without the runtime (the app falls back
  # to a system Python, as it did before the runtime existed).
  log "NOTE: the bundled adapter runtime is built for Apple Silicon (MLX); this is an ${NODE_ARCH} build, so it is skipped."
else
  log "Preparing the local adapter runtime (MLX; Python and packages are downloaded now)..."
  command -v node >/dev/null 2>&1 || die "node is required to prepare the adapter runtime but was not found on PATH."
  node "$PROJECT_DIR/scripts/adapter/prepare-runtime.mjs" \
    --platform darwin-arm64 \
    --out "$RESOURCES/adapter-runtime" \
    --mirror "$ADAPTER_RUNTIME_MIRROR"
  [ -f "$RESOURCES/adapter-runtime/runtime.json" ] || die "The adapter runtime manifest is missing after preparation."
  log "Adapter runtime ready: $(du -sh "$RESOURCES/adapter-runtime" | awk '{print $1}') (signed with the bundle below)."
fi
# The local voice runtime (B7.7) is a second, much smaller runtime: the
# Qwen3-TTS bridge needs a Python with torch, and the model weights are
# downloaded by the user later. It is skipped together with the adapter
# runtime and on Intel builds for the same reason: it is an arm64 binary.
if [ "$SKIP_ADAPTER_RUNTIME" = "1" ]; then
  log "Skipping the local voice runtime (SKIP_ADAPTER_RUNTIME=1)."
elif [ "$NODE_ARCH" != "arm64" ]; then
  log "NOTE: the bundled voice runtime is built for Apple Silicon; this is an ${NODE_ARCH} build, so it is skipped."
else
  log "Preparing the local voice runtime (Qwen3-TTS; Python and inference packages are downloaded now)..."
  # The voice runtime build uses the same uv binary the adapter-runtime step
  # just downloaded, so it does not assume uv is on this machine's PATH.
  export PATH="$RESOURCES/adapter-runtime/bin:$PATH"
  node "$PROJECT_DIR/scripts/voice/prepare-runtime.mjs" \
    --platform darwin-arm64 \
    --out "$RESOURCES/voice-runtime" \
    --mirror "$ADAPTER_RUNTIME_MIRROR"
  [ -f "$RESOURCES/voice-runtime/runtime.json" ] || die "The voice runtime manifest is missing after preparation."
  log "Voice runtime ready: $(du -sh "$RESOURCES/voice-runtime" | awk '{print $1}') (signed with the bundle below)."
fi

# ─── Sign the runtime binaries ─────────────────────────────────────────────
#
# The Python runtimes are added under Resources after the app's own binaries
# were signed. `codesign --deep` on the bundle does not reliably cover loose
# Mach-O files under Resources, and `codesign --verify --deep --strict`
# rejects an unsigned nested binary. Sign every Mach-O file in these trees
# first (symlinks are skipped; their targets are signed).
sign_runtime_tree() {
  local root="$1"
  local label="$2"
  [ -d "$root" ] || return 0
  log "Signing binaries under ${label}..."
  while IFS= read -r -d '' f; do
    file -b "$f" 2>/dev/null | grep -q "Mach-O" || continue
    codesign --force --sign - "$f" >/dev/null 2>&1 || die "Could not sign $f."
  done < <(find "$root" -type f -print0)
}

sign_runtime_tree "$RESOURCES/adapter-runtime" "the local adapter runtime"
sign_runtime_tree "$RESOURCES/voice-runtime" "the local voice runtime"

# ─── Step 6c: sign the bundle ───────────────────────────────────────────────
#
# The bundle itself was not signed — only the binaries inside it were.
#
# And the bundle is what macOS looks at: an unsigned app is refused
# ("Mirrai cannot be opened"), and on an Apple Silicon Mac the refusal
# is immediate. So the app the build produced could not be opened by
# the person who built it, let alone by the person who downloaded it.
#
# A Developer ID identity is used when the keychain has one — that is
# the signature that gets past Gatekeeper. Otherwise the bundle is
# signed ad-hoc, which says "this is the bundle that was built here" —
# enough for macOS to run it, and honest about what it is.
log "Signing the app bundle..."
SIGN_IDENTITY=""
if command -v security >/dev/null 2>&1; then
  # No Developer ID identity is the normal case on a CI runner, and that
  # makes `grep` exit 1. Under `set -euo pipefail` that would kill the script
  # before the ad-hoc fallback below, so treat "no identity" as an empty
  # result instead.
  SIGN_IDENTITY=$(security find-identity -v -p codesigning 2>/dev/null \
    | grep -E 'Developer ID Application:' \
    | head -1 \
    | sed -E 's/.*"(.*)"/\1/' || true)
fi
if [ -n "$SIGN_IDENTITY" ]; then
  log "Signing with: $SIGN_IDENTITY"
  codesign --force --deep --options runtime --timestamp \
    --sign "$SIGN_IDENTITY" "$APP_BUNDLE" || die "Could not sign the app bundle."
else
  log "No Developer ID identity in the keychain; signing ad-hoc."
  codesign --force --deep --sign - "$APP_BUNDLE" || die "Could not sign the app bundle."
fi
# The signature is checked, not assumed: a build that produced an
# unsigned bundle is a build that produced an app macOS will refuse.
codesign --verify --deep --strict "$APP_BUNDLE" || die "The app bundle is not correctly signed."

# ─── Step 7: Create .dmg ────────────────────────────────────────────────────
log "Creating DMG..."
DMG_TMP="$BUILD_DIR/dmg-staging"
DMG_PATH="$BUILD_DIR/${DMG_NAME}.dmg"
rm -rf "$DMG_TMP" "$DMG_PATH"
mkdir -p "$DMG_TMP"

cp -R "$APP_BUNDLE" "$DMG_TMP/"

# Create a symlink to /Applications for drag-and-drop install
ln -s /Applications "$DMG_TMP/Applications"

# Create a README
cat > "$DMG_TMP/README.txt" << 'EOF'
Mirrai — AI Digital Persona Platform

Installation:
  Drag Mirrai.app to the Applications folder.

  Everything Mirrai needs is inside the app: Node.js, PostgreSQL and Redis.
  There is nothing else to download and nothing to configure.

First Launch:
  1. Double-click Mirrai in Applications
  2. If macOS blocks it: System Settings → Privacy & Security → Open Anyway
  3. A terminal window will open showing startup logs
  4. Your browser will open automatically to http://localhost:3000
  5. Register an account and start using Mirrai

Configuration:
  After first launch, edit the config file at:
  ~/Library/Application Support/Mirrai/.env

  Add your AI provider API key (OpenAI, DeepSeek, Claude, etc.)
  Then restart Mirrai for changes to take effect.

To Stop:
  Close the terminal window, or press Ctrl+C.

Notes:
  - Redis comes with Mirrai. It is started automatically when the app starts
    and stopped when it stops; it is what makes the rate limits mean the same
    thing when you run more than one copy.
EOF

hdiutil create \
  -volname "$APP_NAME" \
  -srcfolder "$DMG_TMP" \
  -ov \
  -format UDZO \
  "$DMG_PATH"

# ─── Done ────────────────────────────────────────────────────────────────────
DMG_SIZE=$(du -sh "$DMG_PATH" | awk '{print $1}')
log ""
log "Build complete!"
log "  App:  $APP_BUNDLE"
log "  DMG:  $DMG_PATH ($DMG_SIZE)"
log ""
log "To test: open '$DMG_PATH'"
