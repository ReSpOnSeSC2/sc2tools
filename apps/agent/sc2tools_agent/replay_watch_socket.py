"""Socket hooks for replay opening and deferred downloads."""
from __future__ import annotations

import asyncio
import logging

log = logging.getLogger(__name__)


class ReplayWatchSocket:
    def __init__(self, watch, token, active):
        self.watch, self.token, self.active = watch, token, active
        self._task = None
        self._session = None

    def capability(self):
        return {"replayWatchVersion": 1} if self.watch is not None else {}

    def register(self, sio):
        @sio.on("replay-watch:open")
        async def open_replay(payload):
            session = self._session
            if self.watch is None or session is None or not self.active():
                return {"code": "owner_changed"}
            return await asyncio.to_thread(
                self.watch.open, payload, self.token,
                lambda: self._session is session and self.active(),
            )

    def connected(self):
        self.disconnected()
        if self.watch is not None and self.active():
            self._session = object()
            self._task = asyncio.create_task(self._poll())

    def disconnected(self):
        self._session = None
        if self._task is not None:
            self._task.cancel()
            self._task = None

    async def _poll(self):
        while self.active():
            try:
                await asyncio.to_thread(self.watch.poll, self.token)
            except Exception:
                log.debug("replay_watch_queue_unavailable")
            await asyncio.sleep(60)
