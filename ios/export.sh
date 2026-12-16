#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
: "${TEAM_ID:?Set your Apple developer TEAM_ID}"
: "${BUNDLE_ID:?Set your registered BUNDLE_ID}"
command -v xcodegen >/dev/null || { echo 'Install XcodeGen first.'; exit 1; }
xcodegen generate
mkdir -p build
xcodebuild -scheme ZYPKC -project ZYPKC.xcodeproj -configuration Release -destination 'generic/platform=iOS' -archivePath build/ZYPKC.xcarchive DEVELOPMENT_TEAM="$TEAM_ID" PRODUCT_BUNDLE_IDENTIFIER="$BUNDLE_ID" -allowProvisioningUpdates archive
cat > build/Options.plist <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>method</key><string>release-testing</string>
<key>teamID</key><string>$TEAM_ID</string>
<key>signingStyle</key><string>automatic</string>
</dict></plist>
EOF
xcodebuild -exportArchive -archivePath build/ZYPKC.xcarchive -exportOptionsPlist build/Options.plist -exportPath build/AdHoc -allowProvisioningUpdates
