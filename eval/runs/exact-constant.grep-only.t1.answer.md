ANSWER:
`PIN_ATTEMPTS_MAX` is defined as `5` in the `Constants` object at `mach-foundation/util/src/main/java/cl/bci/sismo/util/constants/Constants.kt:43` (`const val PIN_ATTEMPTS_MAX = 5`).

Mechanism: this constant caps how many PIN entry failures a user gets before the app locks the PIN. The number of failed attempts is persisted in `SharedPreferences` under `SPConstants.PIN_ATTEMPTS_STORED`, incremented by `addPINAttempt()` (`mach-foundation/util/src/main/java/cl/bci/sismo/util/PIN.kt:34-39`). `getPINNumberOfAttemptsLeft()` (`PIN.kt:25-28`) computes `PIN_ATTEMPTS_MAX - getNumberOfPINAttempts(sharedPreferences)`, clamped to a minimum of 0, and `isPINBlocked()` (`PIN.kt:30-32`) returns true once that remaining count hits 0 — i.e. after 5 failed attempts the PIN is blocked. Separately, `pin/src/main/java/cl/bci/sismo/pin/data/repository/impl/RepositoryImpl.kt:5,33` imports `PIN_ATTEMPTS_MAX` and assigns it to a local `MAX_PIN_ATTEMPTS` constant used by the PIN repository implementation. `Constants.PIN_ATTEMPTS_SHOW_WARNING = 1` (`Constants.kt:44`) is used alongside it to trigger a "1 attempt left"-style warning before the lock threshold is reached.

TELEMETRY:
- search_rounds: 1
- tool_calls_total: 3
- files_read: 2
- approx_lines_ingested: 60
- key_files:
  - mach-foundation/util/src/main/java/cl/bci/sismo/util/constants/Constants.kt (defines PIN_ATTEMPTS_MAX = 5)
  - mach-foundation/util/src/main/java/cl/bci/sismo/util/PIN.kt (consumes it for attempt/lock logic)
  - pin/src/main/java/cl/bci/sismo/pin/data/repository/impl/RepositoryImpl.kt (repository-level usage)