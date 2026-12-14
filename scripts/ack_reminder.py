#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Mark a pushed reminder as opened (chest_ready) in data/state.json."""

import argparse
import hmac
import os
import sys

from push_reminders import (
    compute_ack_signature,
    format_iso_beijing,
    load_state,
    now_beijing,
    save_state,
)


def ack_reminder_in_state(
    state: dict,
    reminder_id: str,
    sig: str = "",
    ack_secret: str = "",
    skip_sig_check: bool = False,
) -> tuple[bool, str]:
    target = None
    for item in state.get("reminders", []):
        if str(item.get("id") or "") == reminder_id:
            target = item
            break

    if target is None:
        return False, f"Reminder not found: {reminder_id}"

    if not skip_sig_check and ack_secret:
        ack_token = str(target.get("ackToken") or "")
        expected = compute_ack_signature(reminder_id, ack_token, ack_secret)
        if not sig or not hmac.compare_digest(expected, sig):
            return False, "Invalid signature"

    current_status = target.get("status")
    if current_status == "opened":
        return False, "Reminder chest already opened; keeping opened state"
    if current_status == "chest_ready":
        return False, "Reminder already marked chest_ready"

    now_iso = format_iso_beijing(now_beijing())
    target["status"] = "chest_ready"
    target["openedAt"] = now_iso
    if not target.get("pushedAt"):
        target["pushedAt"] = now_iso
    state["updatedAt"] = now_iso
    return True, f"Reminder {reminder_id} unlocked as chest_ready"


def main() -> int:
    parser = argparse.ArgumentParser(description="Unlock reminder chest after PushPlus message open.")
    parser.add_argument("--state", default=os.environ.get("STATE_FILE", "data/state.json"))
    parser.add_argument("--id", required=True, help="Reminder ID")
    parser.add_argument("--sig", default="", help="HMAC signature from ack link")
    parser.add_argument("--trusted", action="store_true", help="Skip signature verification for manual workflow runs")
    args = parser.parse_args()

    ack_secret = os.environ.get("ACK_SECRET", "").strip()
    state = load_state(args.state)
    changed, message = ack_reminder_in_state(
        state=state,
        reminder_id=args.id.strip(),
        sig=args.sig.strip(),
        ack_secret=ack_secret,
        skip_sig_check=args.trusted,
    )
    print(f"[INFO] {message}")
    if changed:
        save_state(args.state, state)
        print("[INFO] Saved updated state.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
