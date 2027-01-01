"""Fit on clean days only. Greater negative score_samples means more anomalous."""
import numpy as np

FEATURE_VERSION = "capacity-soc-age-volume-v1"


def fit(clean, validation):
    from sklearn.ensemble import IsolationForest
    forest = IsolationForest(n_estimators=80, max_samples=128, random_state=419, n_jobs=1)
    forest.fit(clean)
    scores = -forest.score_samples(validation)
    return forest, float(np.quantile(scores, 0.99, method="higher"))


def decisions(rows, model):
    try:
        forest, threshold = model
        scores = -forest.score_samples([r["observation"]["features"] for r in rows])
        if not np.isfinite(scores).all():
            raise ValueError("Invalid scores")
    except (AttributeError, TypeError, ValueError, RuntimeError):
        scores = [None] * len(rows)
    result = []
    for row, score in zip(rows, scores):
        o = row["observation"]
        checks = {"capacity":o["generationKW"] > 6, "charge":not 0 <= o["soc"] <= 100,
                  "freshness":o["age"] > 30, "volume":o["volume"] > 20000,
                  "price":abs(o["priceRatio"]-1) > 0.5}
        checks.update({k:not o[k] for k in ("unique","enrolled","consistent","authorized","verified","delivered","available")})
        reasons = [k for k,v in checks.items() if v]
        result.append(dict(id=row["id"], reasons=reasons, score=None if score is None else float(score),
                           advisory=bool(score is not None and score > threshold)))
    return result
