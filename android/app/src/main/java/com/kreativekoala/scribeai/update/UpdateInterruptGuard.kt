package com.kreativekoala.scribeai.update

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Screens that must not be interrupted by an update prompt (recording, processing) hold the guard while they are
 * in that state. [canInterrupt] is the hook the update controller asks before showing anything; it is true when nothing holds the guard.
 */
object UpdateInterruptGuard {
    private val holds = MutableStateFlow(0)
    private val _busy = MutableStateFlow(false)

    /** True while at least one screen holds the guard. Compose can observe it to hide the Restart snackbar. */
    val busy: StateFlow<Boolean> = _busy.asStateFlow()

    fun canInterrupt(): Boolean = !_busy.value

    @Synchronized
    fun acquire() {
        holds.value += 1
        _busy.value = true
    }

    @Synchronized
    fun release() {
        holds.value = (holds.value - 1).coerceAtLeast(0)
        _busy.value = holds.value > 0
    }

    /** Holds the guard for as long as [active] is true and this composable is in the composition. */
    @Composable
    fun HoldWhile(active: Boolean) {
        DisposableEffect(active) {
            if (active) acquire()
            onDispose { if (active) release() }
        }
    }
}
