#!/bin/bash
# Sourced by the installed-window fixture. Drive the shipped Settings UI, not a test bridge.
index="$(dirname "$MANIFEST")/web/index.html"
bmp="$RUNNER_TEMP/window-backdrop.bmp"
wallpaper="$RUNNER_TEMP/window-backdrop.png"
cp "$index" "$index.evidence-original"
# The following installer checks reuse the per-user login item. Restore the original registration.
if [ -f "$AGENT" ]; then cp -p "$AGENT" "$RUNNER_TEMP/window-agent-original.plist"; fi

saved() { [ "$(plutil -extract "preferences.$1.$2" raw "$PI_POCKET_DESKTOP_STATE/desktop.json" 2>/dev/null)" = "$3" ]; }
# Drive Settings controls by their accessible names with the installer input driver.
settings_ui() { bounded 25 "$RUNNER_TEMP/desktop-input" "$pid" "$1" 'Desktop Settings — Pi Pocket' "${@:2}"; }
settings_section() { settings_ui click-button "$1"; sleep 0.5; }
settings_toggle() { settings_ui toggle-check "$1"; }
# The option's name, and up when it is above the current option (for the keyboard fallback).
settings_select() { settings_ui choose-option "$1" "$2" "${3:-down}"; }
settings_open() { drive key 43 command; wait_for 'open Desktop Settings' 15 has_windows 2; sleep 2; }
settings_material() {
    settings_open
    settings_section Appearance
    settings_select Blur "$2" "${3:-down}"
    wait_for "save $1 material for the capture" 10 saved appearance material "$1"
    drive escape
    wait_for 'return to Pi Pocket' 15 has_windows 1
}
settings_see_through() {
    settings_open
    settings_section Appearance
    settings_toggle 'See-through background'
    wait_for "save See-through background $1" 10 saved appearance transparent "$1"
    drive escape
    wait_for 'return to Pi Pocket' 15 has_windows 1
}
local_ready() {
    local address
    address="$(plutil -extract url raw "$PI_POCKET_DIR/launcher-running.json" 2>/dev/null)" || return 1
    case "$address" in
        http://127.0.0.1:[0-9]*|http://\[::1\]:[0-9]*) ;;
        *) return 1 ;;
    esac
    curl -fsS --max-time 2 "${address%/}/api/pocket/info" | grep -q '"name":"pi-pocket"'
}
# Put a solid magenta window behind Pi Pocket, capture the screen, and sample the front window: with See-through
# on, the magenta shows through the page ground and the top rows under the window buttons; off, it shows nowhere
# and the top rows are the same page ground as below them (no title bar strip).
# A failed check stops the test only when the window shows no material (PI_POCKET_WINDOW_BACKDROP=clear): a
# runner's virtual display may draw materials flat. The material checks are recorded for the evidence either way.
pixel_check() {
    local name="$1" expect="$2" band="$3" area="${4:-0.1,0.9,0.4,0.85}" backdrop rect scale status
    drive activate
    sleep 1
    "$driver" "$pid" backdrop &
    backdrop=$!
    sleep 2
    shot "$name"
    rect="$(drive client)"
    kill "$backdrop" 2>/dev/null || true
    wait "$backdrop" 2>/dev/null || true
    scale="$(( $(sips -g pixelWidth "$out/$name.png" | awk '/pixelWidth/ {print $2}') / 1024 ))"
    (( scale >= 1 )) || scale=1
    # shellcheck disable=SC2086
    status=0
    bounded 20 node "$here/window-evidence.mjs" see-through "$out/$name.png" "$expect" $rect \
        "$(( band * scale ))" left "$(( 78 * scale ))" "$name" "$area" >> "$out/pixel-assertions.txt" || status=$?
    tail -n 1 "$out/pixel-assertions.txt"
    if [ "$status" != 0 ] && [ "${PI_POCKET_WINDOW_BACKDROP:-}" = clear ]; then return 1; fi
    if [ "$status" != 0 ]; then echo "$name: recorded; the material check is not required on this runner." >> "$out/pixel-assertions.txt"; fi
}
quit_fixture_app() {
    bounded 5 "$app" --quit
    wait_for 'quit' 30 stopped
    wait "$pid"
    pid=""
}

# Some runner images turn on Reduce Transparency. Turn it off in the disposable user
# account so the screenshot tests the material instead of the accessibility fallback.
defaults export com.apple.universalaccess "$RUNNER_TEMP/window-display-export.plist" 2>/dev/null || true
defaults write com.apple.universalaccess reduceTransparency -bool false
defaults write com.apple.universalaccess increaseContrast -bool false
{
    sw_vers
    uname -m
    bounded 10 "$driver" 0 display-effects
} > "$out/material-environment.txt"
bounded 10 node "$here/window-evidence.mjs" wallpaper "$bmp"
sips -s format png "$bmp" --out "$wallpaper" >/dev/null
bounded 10 "$driver" 0 wallpaper "$wallpaper"
# Leave margins around the session window so the wallpaper is visible in the same capture.
defaults write io.github.tannermidd.pi-pocket.launcher 'NSWindow Frame Pi Pocket' '68 52 840 600 0 0 1024 768 '

for mode in light dark; do
    chrome="seamless-see-through-$mode"
    bounded 10 node "$here/window-evidence.mjs" theme "$index" "$mode"
    if [ -f "$LOG" ]; then mv "$LOG" "$RUNNER_TEMP/settings-before-$mode.log"; fi
    "$app" &
    pid=$!
    wait_for 'open the real Pi Pocket page' 60 signed_in
    if [ "$mode" = light ]; then
        settings_open
        settings_section Window
        settings_toggle 'Close to tray'
        wait_for 'save Close to tray off' 10 saved window closeToTray false
        settings_toggle 'Close to tray'
        wait_for 'save Close to tray on' 10 saved window closeToTray true
        if [ -f "$AGENT" ]; then
            settings_toggle 'Launch at login'
            wait_for 'remove the pre-existing Launch at login entry' 10 test ! -e "$AGENT"
        fi
        settings_toggle 'Launch at login'
        wait_for 'register Launch at login with macOS' 10 test -f "$AGENT"
        [ "$(plutil -extract ProgramArguments.5 raw "$AGENT")" = --login ]
        settings_toggle 'Start hidden at login'
        wait_for 'save Start hidden' 10 saved window startHidden true
        settings_select 'Title bar' System
        wait_for 'save System title bar' 10 saved window titleBar system
        settings_select 'Title bar' Seamless up
        wait_for 'save Seamless title bar' 10 saved window titleBar seamless
        settings_select 'Links to Pi Pocket pages' 'System browser'
        wait_for 'save browser link routing' 10 saved window links browser
        settings_select 'Links to Pi Pocket pages' 'App window' up
        wait_for 'save app link routing' 10 saved window links app
        settings_toggle 'Global show/hide shortcut'
        wait_for 'register the global shortcut' 10 saved window shortcutEnabled true
        shot desktop-settings-window

        settings_section Appearance
        settings_toggle 'See-through background'
        wait_for 'enable the see-through background' 10 saved appearance transparent true
        settings_ui focus-field 'Opacity (%)'
        drive key 0 command
        drive key 19
        drive key 28
        drive key 48
        wait_for 'save opacity' 10 saved appearance opacity 28
        settings_select Blur Sidebar
        wait_for 'save Sidebar material' 10 saved appearance material sidebar
        settings_select Blur Window up
        wait_for 'save Window material' 10 saved appearance material window
        shot desktop-settings-appearance
        drive escape
        wait_for 'return to Pi Pocket' 15 has_windows 1
        drive key 35 command shift
        wait_for 'hide Pi Pocket with the global shortcut' 10 has_windows 0
        drive hotkey 35 command shift
        wait_for 'show Pi Pocket with the global shortcut' 10 has_windows 1
    else
        settings_material window Window up # Restore Window after the light Sidebar capture.
    fi
    sleep 2
    shot "$chrome"
    pixel_check "pixels-see-through-$mode" on 28
    settings_open
    # The Settings window is see-through as well. Sample its sidebar, below the sections.
    pixel_check "pixels-settings-see-through-$mode" on 0 0.02,0.24,0.18,0.85
    drive escape
    wait_for 'return to Pi Pocket' 15 has_windows 1
    settings_material sidebar Sidebar
    sleep 2
    shot "seamless-see-through-sidebar-$mode"
    # Capture a native-chrome session sheet over the active material before the opaque comparison.
    drive key 45 command # New Session
    sleep 2
    shot "seamless-see-through-sheet-$mode"
    drive escape
    settings_see_through false
    sleep 2
    shot "seamless-opaque-$mode"
    pixel_check "pixels-opaque-$mode" off 28
    settings_see_through true
    quit_fixture_app
done

# The page and Desktop Settings without a material: the magenta desktop must show through both with See-through
# on, in light and dark, and nowhere with it off. Settings is seamless here, so its clicks have no title bar offset.
export PI_POCKET_WINDOW_BACKDROP=clear
controls="$(dirname "$MANIFEST")/web/window-controls.js"
for mode in light dark; do
    chrome="clear-$mode"
    bounded 10 node "$here/window-evidence.mjs" theme "$index" "$mode"
    # Light uses a page from before the window handshake, as an older or live server sends: it never calls
    # ready(), and the window must still be seamless and see-through.
    older=""
    if [ "$mode" = light ]; then
        older="older-page-"
        bounded 10 node "$here/window-evidence.mjs" older-page "$controls" on
    fi
    if [ -f "$LOG" ]; then mv "$LOG" "$RUNNER_TEMP/clear-before-$mode.log"; fi
    "$app" &
    pid=$!
    wait_for 'open the real Pi Pocket page' 60 signed_in
    saved window titleBar seamless
    saved appearance transparent true
    sleep 2
    pixel_check "pixels-clear-${older}see-through-$mode" on 28
    settings_open
    pixel_check "pixels-clear-settings-see-through-$mode" on 0 0.02,0.24,0.18,0.85
    settings_section Appearance
    settings_toggle 'See-through background'
    wait_for 'save See-through off' 10 saved appearance transparent false
    pixel_check "pixels-clear-settings-opaque-$mode" off 0 0.02,0.24,0.18,0.85
    drive escape
    wait_for 'return to Pi Pocket' 15 has_windows 1
    pixel_check "pixels-clear-${older}opaque-$mode" off 28
    settings_see_through true
    quit_fixture_app
    if [ -n "$older" ]; then bounded 10 node "$here/window-evidence.mjs" older-page "$controls" off; fi
done
unset PI_POCKET_WINDOW_BACKDROP

if [ -f "$LOG" ]; then mv "$LOG" "$RUNNER_TEMP/before-hidden-login.log"; fi
"$app" --login &
pid=$!
wait_for 'start the local server at login' 60 local_ready
sleep 2 # The native controller also checks the new listener before it opens a session.
wait_for 'stay hidden at login' 1 has_windows 0
drive hotkey 35 command shift
wait_for 'open the signed-in session with the saved global shortcut after login' 30 signed_in
main_id="$(drive window-ids)"
drive click 16 16 # The native red close button, not a key equivalent.
wait_for 'hide the session instead of closing the app' 10 has_windows 0
! stopped
drive hotkey 35 command shift
wait_for 'restore the closed window with the global shortcut' 10 has_windows 1
[ "$(drive window-ids)" = "$main_id" ]
settings_open
settings_section Window
settings_toggle 'Launch at login'
wait_for 'remove Launch at login' 10 test ! -e "$AGENT"
settings_toggle 'Start hidden at login'
wait_for 'save Start hidden off' 10 saved window startHidden false
settings_toggle 'Close to tray'
wait_for 'save Close to tray off' 10 saved window closeToTray false
quit_fixture_app
if [ -f "$LOG" ]; then mv "$LOG" "$RUNNER_TEMP/before-visible-login.log"; fi
"$app" --login &
pid=$!
wait_for 'show the signed-in session at login with Start hidden off' 60 signed_in
drive click 16 16
wait_for 'quit on close with Close to tray off' 30 stopped
wait "$pid"
pid=""
mv -f "$index.evidence-original" "$index"
printf '%s\n' 'Changes made through installed Settings survived Quit. The LaunchAgent, title bar choices, and the global shortcut applied in the installed app.' > "$out/settings-assertions.txt"
