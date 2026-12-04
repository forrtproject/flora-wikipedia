#!/usr/bin/env python3
"""Snapshot subscription usage for the three drafting routes, to report per batch.

Claude (Max): the account's 7-day utilisation from Claude Code's OAuth usage endpoint.
Codex (ChatGPT): the latest weekly rate-limit reading in local Codex session logs.
Antigravity: `agy usage` (remaining share of the Gemini weekly and five-hour limits).
These meters cover the whole account, including every other thread, so a batch's difference
is an upper bound on what the batch used. No token or credential is printed or stored.

Usage: subscription_usage.py [LABEL]   (appends a JSON line to runs/edit-prototype-en/usage-log.jsonl)
"""
import datetime
import glob
import json
import os
import subprocess
import sys
import urllib.request

from common import RUN


def claude():
    try:
        tok = json.load(open(os.path.expanduser('~/.claude/.credentials.json')))['claudeAiOauth']['accessToken']
        req = urllib.request.Request('https://api.anthropic.com/api/oauth/usage', headers={
            'Authorization': 'Bearer ' + tok, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': 'claude-code'})
        d = json.load(urllib.request.urlopen(req, timeout=20))
        return {k: {'used_percent': v.get('utilization'), 'resets_at': v.get('resets_at')}
                for k, v in d.items() if isinstance(v, dict) and v.get('utilization') is not None}
    except Exception as e:  # report, never fail a batch over the meter
        return {'error': f'{type(e).__name__} {getattr(e, "code", "")}'.strip()}


def codex():
    best = None
    files = sorted(glob.glob(os.path.expanduser('~/.codex/sessions/*/*/*/*.jsonl')), key=os.path.getmtime)[-5:]
    for f in files:
        for line in open(f, errors='replace'):
            if '"rate_limits"' not in line:
                continue
            try:
                j = json.loads(line)
            except ValueError:
                continue
            rl = (j.get('payload') or {}).get('rate_limits') or j.get('rate_limits')
            if rl and rl.get('primary') and (best is None or j.get('timestamp', '') > best['read_at']):
                best = {'read_at': j.get('timestamp', ''), 'weekly_used_percent': rl['primary']['used_percent']}
    return best or {'error': 'no reading'}


def antigravity():
    try:
        out = subprocess.run(['agy', 'usage'], capture_output=True, text=True, timeout=90).stdout
    except (OSError, subprocess.TimeoutExpired) as e:
        return {'error': type(e).__name__}
    rows = {}
    for line in out.splitlines():
        parts = line.split('\t')
        if len(parts) >= 3 and parts[0] == 'Gemini Models':
            rows[parts[1]] = parts[2]
    return rows or {'error': 'no reading'}


if __name__ == '__main__':
    rec = dict(label=' '.join(sys.argv[1:]), at=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'),
               claude=claude(), codex=codex(), antigravity=antigravity())
    with open(RUN / 'usage-log.jsonl', 'a') as f:
        f.write(json.dumps(rec) + '\n')
    print(json.dumps(rec, indent=1))
