#!/system/bin/sh
if command -v ui_print >/dev/null 2>&1; then
  ui_print "DSH Root Bridge v3.17.1: installing"
fi

if command -v set_perm >/dev/null 2>&1; then
  set_perm "$MODPATH/service.sh" 0 0 0755
  set_perm "$MODPATH/dsh-rootd.sh" 0 0 0755
  set_perm "$MODPATH/watchdog.sh" 0 0 0755
  set_perm "$MODPATH/boot-confirm.sh" 0 0 0755
  set_perm "$MODPATH/post-fs-data.sh" 0 0 0755
  set_perm "$MODPATH/action.sh" 0 0 0755
  set_perm "$MODPATH/uninstall.sh" 0 0 0755
  set_perm "$MODPATH/bin/dsh-txn" 0 0 0755
  set_perm "$MODPATH/bin/dsh-done-clean" 0 0 0755
  set_perm "$MODPATH/bin/dsh-audit" 0 0 0755
  set_perm "$MODPATH/bin/dsh-chroot-helper" 0 0 0755
  set_perm "$MODPATH/client/dsh-root" 0 0 0755
  set_perm "$MODPATH/client/dsh-apply" 0 0 0755
  set_perm "$MODPATH/client/dsh-chroot" 0 0 0755
  set_perm "$MODPATH/client/dsh-run" 0 0 0755
  set_perm "$MODPATH/client/dsh-accel-shim" 0 0 0755
  set_perm "$MODPATH/client/lib.sh" 0 0 0644
  set_perm "$MODPATH/client/accel.sh" 0 0 0644
  set_perm "$MODPATH/client/accel-policy" 0 0 0644
  set_perm "$MODPATH/lib/worker-core.sh" 0 0 0644
  set_perm "$MODPATH/lib/worker-sync.sh" 0 0 0644
  set_perm "$MODPATH/lib/worker-job.sh" 0 0 0644
  set_perm "$MODPATH/lib/paths.sh" 0 0 0644
  set_perm "$MODPATH/chroot-run.sh" 0 0 0755
  set_perm "$MODPATH/accel-install.sh" 0 0 0755
  set_perm "$MODPATH/fix-fake-links.sh" 0 0 0755
fi
