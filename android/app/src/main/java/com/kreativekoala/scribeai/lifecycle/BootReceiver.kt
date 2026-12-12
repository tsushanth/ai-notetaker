package com.kreativekoala.scribeai.lifecycle

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Exists only to start the app process after a reboot. WorkManager 2.9.1 does not persist its JobScheduler jobs (setPersisted(false)),
 * so the daily heartbeat job is gone after a reboot until the process starts again; the RECEIVE_BOOT_COMPLETED permission alone starts
 * nothing (checked on a Samsung S22, 2026-12-12: no job and no process 3 minutes after boot). Starting the process runs
 * Application.onCreate -> [LifecycleReporter.init] -> refresh, which queues the work again. Nothing to do here.
 *
 * Disabled in the manifest and enabled by [LifecycleReporter] only while the record is being kept, so with the flag off (or the person
 * switched it off) the app is never started at boot for this.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        // intentionally empty: the process start did the work
    }
}
