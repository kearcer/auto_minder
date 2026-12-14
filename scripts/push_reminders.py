#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Scan data/state.json for due reminders and send PushPlus notifications.

Designed for GitHub Actions (zero third-party dependencies, explicit UTC+8 timezone).
"""

import argparse
import datetime
import hashlib
import hmac
import html
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

PUSHPLUS_URL = "https://www.pushplus.plus/send"
BEIJING_TZ = datetime.timezone(datetime.timedelta(hours=8))
DEFAULT_TIME = "08:00"


def now_beijing() -> datetime.datetime:
    return datetime.datetime.now(BEIJING_TZ)


def format_iso_beijing(dt: datetime.datetime) -> str:
    return dt.astimezone(BEIJING_TZ).isoformat(timespec="seconds")


def parse_scheduled_datetime(reminder: dict) -> datetime.datetime:
    date_str = str(reminder.get("date") or "").strip()
    time_str = str(reminder.get("time") or DEFAULT_TIME).strip() or DEFAULT_TIME
    if not date_str:
        raise ValueError("Reminder missing date")
    if len(time_str) == 5:
        time_str = f"{time_str}:00"
    dt = datetime.datetime.strptime(f"{date_str} {time_str}", "%Y-%m-%d %H:%M:%S")
    return dt.replace(tzinfo=BEIJING_TZ)


def is_reminder_due(reminder: dict, current_time: datetime.datetime) -> bool:
    if reminder.get("status") != "pending":
        return False
    try:
        scheduled = parse_scheduled_datetime(reminder)
    except ValueError:
        return False
    return scheduled <= current_time.astimezone(BEIJING_TZ)


def compute_ack_signature(reminder_id: str, ack_token: str, secret: str) -> str:
    payload = f"{reminder_id}:{ack_token}".encode("utf-8")
    return hmac.new(secret.encode("utf-8"), payload, hashlib.sha256).hexdigest()[:24]


def get_unlock_code(reminder: dict) -> str:
    token = str(reminder.get("ackToken") or reminder.get("id") or "0000")
    cleaned = "".join(ch for ch in token if ch.isalnum()).upper()
    return (cleaned[:4] or "8888").ljust(4, "8")


def build_pushplus_html(
    reminder: dict,
    ack_base_url: str = "",
    ack_secret: str = "",
) -> str:
    title = html.escape(str(reminder.get("title") or "未命名待办"))
    note = html.escape(str(reminder.get("note") or "")).replace("\n", "<br/>")
    date_str = html.escape(str(reminder.get("date") or ""))
    time_str = html.escape(str(reminder.get("time") or DEFAULT_TIME))
    reminder_id = str(reminder.get("id") or "")
    ack_token = str(reminder.get("ackToken") or "")
    unlock_code = html.escape(get_unlock_code(reminder))

    ack_section = ""
    pixel_tag = ""
    base_url = ack_base_url.strip().rstrip("/")
    if base_url and ack_secret and reminder_id and ack_token:
        sig = compute_ack_signature(reminder_id, ack_token, ack_secret)
        query = urllib.parse.urlencode({"id": reminder_id, "sig": sig})
        pixel_url = html.escape(f"{base_url}/pixel?{query}", quote=True)
        ack_url = html.escape(f"{base_url}/ack?{query}", quote=True)
        pixel_tag = (
            f'<img src="{pixel_url}" width="1" height="1" alt="" '
            f'style="display:block;width:1px;height:1px;border:0;opacity:0;" />'
        )
        ack_section = (
            '<div style="margin-top:20px;text-align:center;">'
            f'<a href="{ack_url}" style="display:inline-block;padding:12px 24px;'
            'background:linear-gradient(125deg,#f59e0b,#ea580c);color:#ffffff;'
            'text-decoration:none;border-radius:12px;font-weight:700;font-size:15px;">'
            '🎁 确认已查收 · 立即解锁宝箱'
            '</a>'
            '<p style="margin:10px 0 0;font-size:12px;color:#667085;">'
            '打开本消息时已尝试自动解锁；若返回小程序未变宝箱，点上方按钮即可立刻解锁。'
            '</p>'
            '</div>'
        )
    else:
        ack_section = (
            '<div style="margin-top:18px;padding:12px 14px;background:#fffbeb;'
            'border:1px solid #fde68a;border-radius:12px;font-size:13px;color:#92400e;">'
            f'🎁 <strong>宝箱口令：{unlock_code}</strong><br/>'
            '请打开微信小程序「Auto Minder」，该待办已可解锁为宝箱，随机开出 <strong>30~100 金币</strong>！'
            '</div>'
        )

    note_block = ""
    if note:
        note_block = (
            '<div style="margin-top:12px;padding:12px 14px;background:#f8fafc;'
            'border-radius:10px;color:#475467;font-size:14px;line-height:1.6;">'
            f'{note}'
            '</div>'
        )

    return (
        '<div style="font-family:-apple-system,BlinkMacSystemFont,\'PingFang SC\',sans-serif;'
        'max-width:520px;margin:0 auto;padding:20px;background:#ffffff;border-radius:16px;'
        'border:1px solid #f1f5f9;">'
        '<div style="font-size:12px;font-weight:700;color:#d97706;letter-spacing:0.5px;">'
        '⏰ AUTO MINDER 定时提醒'
        '</div>'
        f'<h2 style="margin:8px 0 0;font-size:20px;color:#101828;line-height:1.4;">{title}</h2>'
        f'<div style="margin-top:8px;font-size:13px;color:#667085;">计划时间：{date_str} {time_str} (北京时间)</div>'
        f'{note_block}'
        '<div style="margin-top:16px;padding:12px 14px;background:#fef3c7;border-radius:12px;'
        'font-size:13px;color:#b45309;line-height:1.6;">'
        '✨ 查收本提醒后，再打开微信小程序「Auto Minder」，该待办项将变成<strong>神秘宝箱</strong>，'
        '开启可随机获得 <strong>30 ~ 100 金币</strong>并永久累计！'
        '</div>'
        f'{ack_section}'
        f'{pixel_tag}'
        '</div>'
    )


def send_pushplus(token: str, title: str, html_content: str, timeout: int = 20) -> tuple[bool, str]:
    payload = {
        "token": token,
        "title": title,
        "content": html_content,
        "template": "html",
    }
    req = urllib.request.Request(
        PUSHPLUS_URL,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json; charset=utf-8"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:
        return False, f"request error: {exc}"

    if isinstance(body, dict) and str(body.get("code")) == "200":
        return True, str(body.get("data") or "")
    return False, f"pushplus error: {body}"


def load_state(path: str) -> dict:
    with open(path, "r", encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, dict):
        raise ValueError("state.json root must be an object")
    data.setdefault("version", 1)
    data.setdefault("coins", 0)
    data.setdefault("totalEarnedCoins", 0)
    data.setdefault("totalSpentCoins", 0)
    data.setdefault("totalChestsOpened", 0)
    data.setdefault("totalPacksOpened", 0)
    data.setdefault("reminders", [])
    data.setdefault("coinHistory", [])
    data.setdefault("packHistory", [])
    data.setdefault("cardCollection", {})
    data.setdefault("deletedIds", [])
    return data


def save_state(path: str, state: dict) -> None:
    tmp_path = f"{path}.tmp"
    with open(tmp_path, "w", encoding="utf-8") as fh:
        json.dump(state, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    os.replace(tmp_path, path)


def process_due_reminders(
    state: dict,
    token: str,
    current_time: datetime.datetime,
    ack_base_url: str = "",
    ack_secret: str = "",
    dry_run: bool = False,
    force_id: str = "",
    sender=send_pushplus,
) -> tuple[int, list[str]]:
    sent_count = 0
    errors: list[str] = []
    now_iso = format_iso_beijing(current_time)

    for reminder in state.get("reminders", []):
        rem_id = str(reminder.get("id") or "")
        should_send = False
        if force_id:
            should_send = rem_id == force_id and reminder.get("status") in ("pending", "pushed")
        else:
            should_send = is_reminder_due(reminder, current_time)

        if not should_send:
            continue

        title_text = str(reminder.get("title") or "待办事项").strip()
        push_title = f"⏰ 待办提醒：{title_text[:40]}"
        push_html = build_pushplus_html(reminder, ack_base_url=ack_base_url, ack_secret=ack_secret)

        if dry_run:
            print(f"[DRY-RUN] Would push reminder {rem_id}: {push_title}")
            sent_count += 1
            continue

        ok, info = sender(token, push_title, push_html)
        if ok:
            reminder["status"] = "pushed"
            reminder["pushedAt"] = now_iso
            reminder["pushMessageId"] = info
            reminder["ackViaRelay"] = bool(ack_base_url.strip() and ack_secret)
            sent_count += 1
            print(f"[OK] Pushed reminder {rem_id} (msg_id={info})")
        else:
            msg = f"Failed to push reminder {rem_id}: {info}"
            errors.append(msg)
            print(f"[ERROR] {msg}", file=sys.stderr)

    if sent_count > 0 and not dry_run:
        state["updatedAt"] = now_iso

    return sent_count, errors


def main() -> int:
    parser = argparse.ArgumentParser(description="Push due Auto Minder reminders via PushPlus.")
    parser.add_argument("--state", default=os.environ.get("STATE_FILE", "data/state.json"))
    parser.add_argument("--dry-run", action="store_true", help="Do not call PushPlus or write state")
    parser.add_argument("--force-id", default="", help="Force push a specific reminder ID")
    args = parser.parse_args()

    token = os.environ.get("PUSHPLUS_TOKEN", "").strip()
    ack_base_url = os.environ.get("ACK_BASE_URL", "").strip()
    ack_secret = os.environ.get("ACK_SECRET", "").strip()

    state = load_state(args.state)
    current_time = now_beijing()
    due_candidates = [
        r for r in state.get("reminders", [])
        if (args.force_id and r.get("id") == args.force_id) or is_reminder_due(r, current_time)
    ]
    if not due_candidates:
        print(f"[INFO] No due reminders at {format_iso_beijing(current_time)}.")
        return 0

    if not token and not args.dry_run:
        print("[ERROR] PUSHPLUS_TOKEN environment variable is not set.", file=sys.stderr)
        return 1

    sent_count, errors = process_due_reminders(
        state=state,
        token=token,
        current_time=current_time,
        ack_base_url=ack_base_url,
        ack_secret=ack_secret,
        dry_run=args.dry_run,
        force_id=args.force_id,
    )

    if sent_count > 0 and not args.dry_run:
        save_state(args.state, state)
        print(f"[INFO] Saved updated state ({sent_count} reminder(s) pushed).")

    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
