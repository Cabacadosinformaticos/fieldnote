"""Entry point of the scheduler service: ``python -m scheduler.main``."""

from __future__ import annotations

import logging
import signal

from .service import SchedulerService
from .settings import Settings

logger = logging.getLogger(__name__)


def main() -> None:
    """Boot the scheduler process, wire shutdown signals, and run the 5 s loop."""
    settings = Settings()
    # Fall back to INFO if someone passes a typo in FIELDNOTE_LOG_LEVEL.
    logging.basicConfig(
        level=getattr(logging, settings.log_level, logging.INFO),
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    service = SchedulerService(settings)

    def _stop(signum: int, _frame: object) -> None:
        # Cooperative stop: let the current cycle finish so we don't abort mid-send.
        logger.info("signal %s received, stopping", signum)
        service.stop()

    # Handle both Kubernetes/Docker termination (SIGTERM) and local Ctrl-C (SIGINT).
    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    try:
        service.run_forever()
    finally:
        # Always release the leader lease on clean exit so the standby takes over
        # on its next tick (~0.4 s) instead of waiting out the 15 s TTL.
        service.close()


if __name__ == "__main__":
    main()
