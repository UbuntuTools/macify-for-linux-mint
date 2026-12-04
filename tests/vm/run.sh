#!/usr/bin/env bash
# Linux Mint test machine in a QEMU window (UEFI, 4 GB RAM, 4 CPUs, a 40 GB disk).
#
# Usage: tests/vm/run.sh install    boot the Mint ISO to install it on the disk
#        tests/vm/run.sh            boot the installed system
#
# Lives in $MINT_VM_DIR (default: ../test-vms next to this repo), outside git.
# SSH into the installed system: ssh -p 2222 <user>@localhost
# Screenshots: echo "screendump /tmp/x.png -f png" | socat - UNIX-CONNECT:$MINT_VM_DIR/monitor.sock
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
vm="${MINT_VM_DIR:-$repo/../test-vms}"
iso="$(find "$vm" -maxdepth 1 -name 'linuxmint-*-cinnamon-64bit*.iso' | sort -V | tail -1)"
[[ -f $vm/mint.qcow2 ]] || qemu-img create -q -f qcow2 "$vm/mint.qcow2" 40G
[[ -f $vm/mint-vars.fd ]] || cp /usr/share/OVMF/OVMF_VARS_4M.fd "$vm/mint-vars.fd"

media=()
if [[ ${1:-} == install ]]; then
    [[ -f $iso ]] || { echo "No Linux Mint ISO in $vm" >&2; exit 1; }
    media=(-drive "media=cdrom,readonly=on,file=$iso" -boot once=d)
fi

# shellcheck disable=SC2054  # the commas belong to QEMU options, not to the array
exec qemu-system-x86_64 -name "Linux Mint (Macify tests)" -machine q35 -enable-kvm -cpu host -smp 4 -m 4096 \
    -drive if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd \
    -drive if=pflash,format=raw,file="$vm/mint-vars.fd" \
    -drive if=virtio,format=qcow2,file="$vm/mint.qcow2" \
    "${media[@]}" \
    -device VGA,xres=1920,yres=1080,edid=on,vgamem_mb=64 -display gtk,zoom-to-fit=on \
    -device qemu-xhci -device usb-tablet \
    -audiodev pipewire,id=snd -device intel-hda -device hda-duplex,audiodev=snd \
    -nic user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:2222-:22 \
    -monitor unix:"$vm/monitor.sock",server,nowait
