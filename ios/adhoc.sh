#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
umask 077
work=$(mktemp -d "$RUNNER_TEMP/zy.XXXXXX")
keychain="$work/build.keychain-db"
profile=""
cleanup() {
  security delete-keychain "$keychain" 2>/dev/null || true
  if [[ -n "$profile" ]]; then rm -f "$profile"; fi
  rm -f "$work"/{sign.p12,driver.mobileprovision,profile.plist,export.plist}
}
trap cleanup EXIT
printf %s "$P12" | base64 -D > "$work/sign.p12"
printf %s "$PROFILE" | base64 -D > "$work/driver.mobileprovision"
unset PROFILE P12
security cms -D -i "$work/driver.mobileprovision" > "$work/profile.plist"
read_profile() { /usr/libexec/PlistBuddy -c "Print :$1" "$work/profile.plist"; }
[[ "$(read_profile Entitlements:application-identifier)" == "7GV3WPH5JN.com.zypkcr-d.driver" ]]
[[ "$(read_profile Entitlements:get-task-allow)" == false ]]
read_profile ProvisionedDevices:0 >/dev/null
uuid=$(read_profile UUID)
[[ "$uuid" =~ ^[A-Fa-f0-9-]{36}$ ]]
dir="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"
mkdir -p "$dir" build
profile="$dir/$uuid.mobileprovision"
cp "$work/driver.mobileprovision" "$profile"
secret=$(openssl rand -hex 24)
security create-keychain -p "$secret" "$keychain"
security unlock-keychain -p "$secret" "$keychain"
security import "$work/sign.p12" -P "$PASS" -A -t cert -f pkcs12 -k "$keychain"
unset PASS
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$secret" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain" "$HOME/Library/Keychains/login.keychain-db"
identity=$(security find-identity -v -p codesigning "$keychain" | awk '/Apple Distribution/{print $2; exit}')
[[ "$identity" =~ ^[A-Fa-f0-9]{40}$ ]]
entitlements="$work/Driver.entitlements"
plutil -create xml1 "$entitlements"
[[ "$(read_profile Entitlements:aps-environment)" == production ]]
/usr/libexec/PlistBuddy -c "Add :aps-environment string production" "$entitlements"
if [[ "$(read_profile Entitlements:com.apple.developer.carplay-maps 2>/dev/null || true)" == true ]]; then
  capability=com.apple.developer.carplay-maps
  delegate=CarDisplayDelegate
elif [[ "$(read_profile Entitlements:com.apple.developer.carplay-driving-task 2>/dev/null || true)" == true ]]; then
  capability=com.apple.developer.carplay-driving-task
  delegate=DriverTaskDelegate
else
  echo "::error::CarPlay entitlement missing from the Ad Hoc profile."
  exit 1
fi
/usr/libexec/PlistBuddy -c "Add :$capability bool true" "$entitlements"
  /usr/libexec/PlistBuddy -c "Add :UIApplicationSceneManifest dict" \
    -c "Add :UIApplicationSceneManifest:UIApplicationSupportsMultipleScenes bool true" \
    -c "Add :UIApplicationSceneManifest:UISceneConfigurations dict" \
    -c "Add :UIApplicationSceneManifest:UISceneConfigurations:CPTemplateApplicationSceneSessionRoleApplication array" \
    -c "Add :UIApplicationSceneManifest:UISceneConfigurations:CPTemplateApplicationSceneSessionRoleApplication:0 dict" \
    -c "Add :UIApplicationSceneManifest:UISceneConfigurations:CPTemplateApplicationSceneSessionRoleApplication:0:UISceneClassName string CPTemplateApplicationScene" \
    -c "Add :UIApplicationSceneManifest:UISceneConfigurations:CPTemplateApplicationSceneSessionRoleApplication:0:UISceneDelegateClassName string ZYPKC.$delegate" Info.plist
xcodebuild -project ZYPKC.xcodeproj -scheme ZYPKC -configuration Release -destination 'generic/platform=iOS' -archivePath build/ZYPKC.xcarchive DRIVER_IDENTITY="$identity" DRIVER_PROFILE="$uuid" DRIVER_ENTITLEMENTS="$entitlements" archive
cat > "$work/export.plist" <<EOF
<plist version="1.0"><dict>
<key>method</key><string>release-testing</string>
<key>teamID</key><string>7GV3WPH5JN</string>
<key>signingStyle</key><string>manual</string>
<key>signingCertificate</key><string>$identity</string>
<key>provisioningProfiles</key><dict><key>com.zypkcr-d.driver</key><string>$uuid</string></dict>
</dict></plist>
EOF
xcodebuild -exportArchive -archivePath build/ZYPKC.xcarchive -exportPath build/AdHoc -exportOptionsPlist "$work/export.plist"
unzip -q build/AdHoc/*.ipa -d "$work"
codesign --verify --deep --strict "$work"/Payload/*.app
codesign -d --entitlements :- "$work"/Payload/*.app > "$work/signed.plist"
[[ "$(plutil -extract aps-environment raw "$work/signed.plist")" == production ]]
[[ "$(/usr/libexec/PlistBuddy -c "Print :$capability" "$work/signed.plist")" == true ]]
echo "Verified signed $capability"
cmp "$profile" "$work"/Payload/*.app/embedded.mobileprovision
for plist in "$work"/Payload/*.app/Info.plist; do
  [[ "$(plutil -extract CFBundleShortVersionString raw "$plist")" == "4.0" ]]
  [[ "$(plutil -extract CFBundleVersion raw "$plist")" == "15" ]]
done
