#!/usr/bin/env python3
# -*- coding: utf-8 -*-

import datetime
import json
import os
import sys
import tempfile
import unittest

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import ack_reminder  # noqa: E402
import push_reminders  # noqa: E402


class AutoMinderScriptsTest(unittest.TestCase):
    def setUp(self):
        self.bj = push_reminders.BEIJING_TZ
        self.sample_state = {
            "version": 1,
            "coins": 0,
            "totalChestsOpened": 0,
            "updatedAt": "2026-12-14T19:00:00+08:00",
            "reminders": [
                {
                    "id": "rem_due_1",
                    "title": "交水电费",
                    "note": "记得看燃气表",
                    "date": "2026-12-15",
                    "time": "08:00",
                    "status": "pending",
                    "ackToken": "abcd1234ef567890",
                    "createdAt": "2026-12-14T19:00:00+08:00",
                    "pushedAt": None,
                    "openedAt": None,
                    "chestOpenedAt": None,
                    "rewardCoins": None,
                    "pushMessageId": None,
                },
                {
                    "id": "rem_future_1",
                    "title": "年度体检",
                    "note": "",
                    "date": "2026-12-20",
                    "time": "09:30",
                    "status": "pending",
                    "ackToken": "1122334455667788",
                    "createdAt": "2026-12-14T19:00:00+08:00",
                    "pushedAt": None,
                    "openedAt": None,
                    "chestOpenedAt": None,
                    "rewardCoins": None,
                    "pushMessageId": None,
                },
                {
                    "id": "rem_opened_1",
                    "title": "已完成待办",
                    "note": "",
                    "date": "2026-12-10",
                    "time": "08:00",
                    "status": "opened",
                    "ackToken": "9988776655443322",
                    "createdAt": "2026-12-09T10:00:00+08:00",
                    "pushedAt": "2026-12-10T08:05:00+08:00",
                    "openedAt": "2026-12-10T08:10:00+08:00",
                    "chestOpenedAt": "2026-12-10T08:12:00+08:00",
                    "rewardCoins": 88,
                    "pushMessageId": "msg-old",
                },
            ],
            "coinHistory": [],
            "deletedIds": [],
        }

    def test_due_check_respects_beijing_timezone(self):
        # 2026-12-14 23:59 UTC == 2026-12-15 07:59 Beijing -> not due yet
        before = datetime.datetime(2026, 12, 14, 23, 59, tzinfo=datetime.timezone.utc)
        self.assertFalse(push_reminders.is_reminder_due(self.sample_state["reminders"][0], before))

        # 2026-12-15 00:00 UTC == 2026-12-15 08:00 Beijing -> due now
        exact = datetime.datetime(2026, 12, 15, 0, 0, tzinfo=datetime.timezone.utc)
        self.assertTrue(push_reminders.is_reminder_due(self.sample_state["reminders"][0], exact))
        self.assertFalse(push_reminders.is_reminder_due(self.sample_state["reminders"][1], exact))
        self.assertFalse(push_reminders.is_reminder_due(self.sample_state["reminders"][2], exact))

    def test_html_includes_pixel_and_ack_button_when_relay_configured(self):
        rem = self.sample_state["reminders"][0]
        html_out = push_reminders.build_pushplus_html(
            rem,
            ack_base_url="https://demo.vercel.app/",
            ack_secret="my-secret",
        )
        sig = push_reminders.compute_ack_signature("rem_due_1", "abcd1234ef567890", "my-secret")
        self.assertIn(f"https://demo.vercel.app/pixel?id=rem_due_1&amp;sig={sig}", html_out)
        self.assertIn(f"https://demo.vercel.app/ack?id=rem_due_1&amp;sig={sig}", html_out)
        self.assertIn("交水电费", html_out)
        self.assertIn("30 ~ 100 金币", html_out)

    def test_html_includes_unlock_code_without_relay(self):
        rem = self.sample_state["reminders"][0]
        html_out = push_reminders.build_pushplus_html(rem)
        self.assertIn("ABCD", html_out)
        self.assertNotIn("/pixel?", html_out)

    def test_process_due_reminders_updates_only_due_and_is_idempotent(self):
        calls = []

        def fake_sender(token, title, content):
            calls.append((token, title, content))
            return True, "pp_12345"

        now = datetime.datetime(2026, 12, 15, 8, 5, tzinfo=self.bj)
        sent, errors = push_reminders.process_due_reminders(
            state=self.sample_state,
            token="test-token",
            current_time=now,
            ack_base_url="https://relay.example.com",
            ack_secret="sec",
            sender=fake_sender,
        )
        self.assertEqual(sent, 1)
        self.assertEqual(errors, [])
        self.assertEqual(len(calls), 1)
        self.assertEqual(self.sample_state["reminders"][0]["status"], "pushed")
        self.assertEqual(self.sample_state["reminders"][0]["pushMessageId"], "pp_12345")
        self.assertEqual(self.sample_state["reminders"][1]["status"], "pending")

        # Second run should not re-push
        sent2, errors2 = push_reminders.process_due_reminders(
            state=self.sample_state,
            token="test-token",
            current_time=now,
            sender=fake_sender,
        )
        self.assertEqual(sent2, 0)
        self.assertEqual(errors2, [])

    def test_failed_push_keeps_pending_for_retry(self):
        def failing_sender(token, title, content):
            return False, "network timeout"

        now = datetime.datetime(2026, 12, 15, 8, 5, tzinfo=self.bj)
        sent, errors = push_reminders.process_due_reminders(
            state=self.sample_state,
            token="test-token",
            current_time=now,
            sender=failing_sender,
        )
        self.assertEqual(sent, 0)
        self.assertEqual(len(errors), 1)
        self.assertEqual(self.sample_state["reminders"][0]["status"], "pending")

    def test_ack_reminder_verifies_sig_and_unlocks_chest(self):
        self.sample_state["reminders"][0]["status"] = "pushed"
        secret = "super-secret"
        good_sig = push_reminders.compute_ack_signature("rem_due_1", "abcd1234ef567890", secret)

        # Wrong signature rejected
        changed, msg = ack_reminder.ack_reminder_in_state(
            self.sample_state, "rem_due_1", sig="bad_sig", ack_secret=secret
        )
        self.assertFalse(changed)
        self.assertIn("Invalid signature", msg)
        self.assertEqual(self.sample_state["reminders"][0]["status"], "pushed")

        # Valid signature unlocks chest
        changed, _ = ack_reminder.ack_reminder_in_state(
            self.sample_state, "rem_due_1", sig=good_sig, ack_secret=secret
        )
        self.assertTrue(changed)
        self.assertEqual(self.sample_state["reminders"][0]["status"], "chest_ready")
        self.assertIsNotNone(self.sample_state["reminders"][0]["openedAt"])

        # Already opened chest must never be downgraded
        opened_sig = push_reminders.compute_ack_signature("rem_opened_1", "9988776655443322", secret)
        changed_opened, _ = ack_reminder.ack_reminder_in_state(
            self.sample_state, "rem_opened_1", sig=opened_sig, ack_secret=secret
        )
        self.assertFalse(changed_opened)
        self.assertEqual(self.sample_state["reminders"][2]["status"], "opened")

    def test_state_file_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            state_path = os.path.join(tmpdir, "state.json")
            push_reminders.save_state(state_path, self.sample_state)
            loaded = push_reminders.load_state(state_path)
            self.assertEqual(len(loaded["reminders"]), 3)
            self.assertEqual(loaded["reminders"][0]["title"], "交水电费")


if __name__ == "__main__":
    unittest.main()
