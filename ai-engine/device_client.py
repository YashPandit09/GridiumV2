"""Disposable local Ed25519 simulated meter signer (Phase 7).

Private key stays strictly local inside the DeviceClient instance. Only the
public key PEM is exported for registration with the gateway device registry.
"""
from __future__ import annotations

import base64
from datetime import datetime, timezone
import json

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey


def _js_num(val: float):
    f = float(val)
    return int(f) if f.is_integer() else f


def canonical_reading_bytes(reading: dict) -> bytes:
    """Serialize reading identically to backend/auth/devices.js for Ed25519 signing."""
    obj = {
        "deviceId": reading["deviceId"],
        "generationKW": _js_num(reading["generationKW"]),
        "loadKW": _js_num(reading["loadKW"]),
        "nodeId": int(reading["nodeId"]),
        "observedAt": reading["observedAt"],
        "registrationVersion": int(reading["registrationVersion"]),
        "runId": reading["runId"],
        "schemaVersion": 1,
        "sequence": int(reading["sequence"]),
        "socPct": _js_num(reading["socPct"]),
        "units": {"charge": "%", "power": "kW"},
    }
    return json.dumps(obj, separators=(",", ":")).encode("utf-8")


class DeviceClient:
    """Simulated household smart meter holding a disposable Ed25519 signing key."""

    def __init__(self, device_id: str, node_id: int, registration_version: int = 1):
        self.device_id = device_id
        self.node_id = int(node_id)
        self.registration_version = int(registration_version)
        self._private_key = Ed25519PrivateKey.generate()
        self.public_key_pem = self._private_key.public_key().public_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PublicFormat.SubjectPublicKeyInfo,
        ).decode("ascii")

    def export_registration(self) -> dict:
        return {
            "deviceId": self.device_id,
            "nodeId": self.node_id,
            "registrationVersion": self.registration_version,
            "publicKeyPem": self.public_key_pem,
        }

    def sign_reading(
        self,
        *,
        run_id: str,
        sequence: int,
        generation_kw: float,
        load_kw: float,
        soc_pct: float,
        observed_at: str | None = None,
    ) -> dict:
        ts = observed_at or datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        reading = {
            "schemaVersion": 1,
            "deviceId": self.device_id,
            "registrationVersion": self.registration_version,
            "nodeId": self.node_id,
            "runId": run_id,
            "sequence": int(sequence),
            "observedAt": ts,
            "units": {"power": "kW", "charge": "%"},
            "generationKW": float(generation_kw),
            "loadKW": float(load_kw),
            "socPct": float(soc_pct),
        }
        sig = self._private_key.sign(canonical_reading_bytes(reading))
        reading["signatureB64"] = base64.b64encode(sig).decode("ascii")
        return reading
