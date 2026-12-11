#!/bin/sh
# Builds the installable plugin file from the plugin folder.
set -e
cd "$(dirname "$0")"
rm -f AutoImport.ccx
cd plugin && zip -qr -X ../AutoImport.ccx . -x '*.DS_Store'
echo "Built AutoImport.ccx"
