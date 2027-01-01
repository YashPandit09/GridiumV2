"""Cross-language Ed25519 signing test verifying Python DeviceClient against Node devices.js (Phase 7)."""
import json
from pathlib import Path
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from device_client import DeviceClient

ROOT = Path(__file__).resolve().parents[2]


def test_python_device_client_signature_verifies_in_node_ed25519_registry():
    client = DeviceClient("meter-node-0", node_id=0, registration_version=1)
    reg = client.export_registration()
    assert "PRIVATE KEY" not in reg["publicKeyPem"]
    reading_int = client.sign_reading(run_id="run-x", sequence=1, generation_kw=5.0, load_kw=2.0, soc_pct=50.0)
    reading_frac = client.sign_reading(run_id="run-x", sequence=2, generation_kw=5.25, load_kw=1.37, soc_pct=61.5)

    boundary = [client.sign_reading(run_id="run-x", sequence=i, generation_kw=value, load_kw=value, soc_pct=0)
                for i, value in enumerate([0, 0.125, 1e-5, 1e-6, 1e-7, 1.23456789e-5, 1e-10], 10)]
    node_script = """
    const { createDeviceRegistry } = require('./backend/auth/devices');
    (async () => {
      const payload = JSON.parse(process.argv[1]);
      const reg = createDeviceRegistry();
      await reg.enroll(payload.reg);
      const r1 = await reg.ingestReading(payload.r1);
      const r2 = await reg.ingestReading(payload.r2);
      const dup = await reg.ingestReading(payload.r1);
      const bad = await reg.ingestReading({ ...payload.r2, sequence: 3, loadKW: 99.9 });
      const results = await Promise.all(payload.boundary.map(item => reg.ingestReading(item)));
      console.log(JSON.stringify({ r1, r2, dup, bad, results }));
    })();
    """
    proc = subprocess.run(
        ["node", "-e", node_script, json.dumps({"reg": reg, "r1": reading_int, "r2": reading_frac, "boundary": boundary})],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
        timeout=15,
    )
    out = json.loads(proc.stdout.strip())
    assert all(x["accepted"] for x in out["results"])
    assert out["r1"]["accepted"] is True
    assert out["r2"]["accepted"] is True
    assert out["dup"]["status"] == 409
    assert out["bad"]["reason"] == "invalid_signature"
