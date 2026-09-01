"""
mitmproxy addon that decodes a captured .flow file into a single JSON array of
request/response pairs (method, url, headers, and parsed JSON bodies where
possible). Used to inspect the exact wire traffic between mega-prompt's agent
mode and the LLM provider, independent of what mega-prompt's own `_agent.json`
tool-activity log reports.

Usage (see README.md in this folder):
  mitmdump -n -r output/mitm-capture.flow -s dump_addon.py

Output path defaults to output/mitm-decoded.json (relative to the current
working directory); override with the MITM_DECODE_OUT environment variable.
"""

import json
import os

OUT_PATH = os.environ.get("MITM_DECODE_OUT", "output/mitm-decoded.json")


class FlowExporter:
    def __init__(self):
        self.out = []

    def response(self, flow):
        entry = {
            "method": flow.request.method,
            "url": flow.request.pretty_url,
            "request_headers": dict(flow.request.headers),
            "status_code": flow.response.status_code if flow.response else None,
        }
        try:
            entry["request_json"] = json.loads(flow.request.get_text())
        except Exception:
            entry["request_text"] = (flow.request.get_text() or "")[:3000]
        try:
            entry["response_json"] = json.loads(flow.response.get_text()) if flow.response else None
        except Exception:
            entry["response_text"] = (flow.response.get_text() or "")[:3000] if flow.response else None
        self.out.append(entry)

    def done(self):
        os.makedirs(os.path.dirname(OUT_PATH) or ".", exist_ok=True)
        with open(OUT_PATH, "w") as f:
            json.dump(self.out, f, indent=2)
        print(f"Decoded {len(self.out)} request/response pair(s) to {OUT_PATH}")


addons = [FlowExporter()]
