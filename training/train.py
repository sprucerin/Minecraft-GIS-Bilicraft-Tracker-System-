"""Offline training worker. Receives only feature columns and anonymous group IDs over stdin."""
import json
import sys
import warnings

import lightgbm as lgb
import numpy as np
import optuna
from sklearn.metrics import average_precision_score
from sklearn.model_selection import StratifiedGroupKFold

warnings.filterwarnings("ignore", category=UserWarning, module="lightgbm")
optuna.logging.set_verbosity(optuna.logging.ERROR)


def send(**data):
    print(json.dumps(data, allow_nan=False, separators=(",", ":")), flush=True)


def evaluate(y, scores, threshold, meters, indexes=None, ranking=None):
    pred = scores >= threshold
    wrong = pred != y
    tp = int((pred & y).sum())
    fp = int((pred & ~y).sum())
    fn = int((~pred & y).sum())
    tn = len(y) - tp - fp - fn
    precision = tp / max(tp + fp, 1)
    recall = tp / max(tp + fn, 1)
    f1 = 2 * tp / max(2 * tp + fp + fn, 1)
    distance = float(meters[wrong].sum()) / max(float(meters.sum()), 1e-9)
    objective = .5 * f1 + .3 * (1 - distance) + .2 * precision
    if indexes is None:
        return objective
    errors = np.flatnonzero(wrong)
    errors = errors[np.argsort(-meters[errors])[:100]]
    return dict(count=len(y), tp=tp, fp=fp, fn=fn, tn=tn, accuracy=(tp+tn)/max(len(y), 1),
                precision=precision, recall=recall, f1=f1, objective=objective if len(y) else 0,
                distanceError=distance, ap=float(average_precision_score(y, scores if ranking is None else ranking)) if y.any() and (~y).any() else None,
                errors=[dict(index=int(indexes[j]), score=int(scores[j]), label=int(y[j])) for j in errors])


def ramp(x, ref, power=2):
    return 1 / (1 + (ref / np.maximum(x, 1e-12)) ** power) * (x > 0)


def tuned(f, w):
    # The server verifies parity with the TypeScript implementation before saving.
    v = f["v"]
    speed = w["speed"] * 34 * ramp(v, w["velocity"], 3)
    displacement = w["displacement"] * 8 * ramp(f["d"], w["distance"]) if w["distance"] is not None else 0
    relative = np.clip((v / np.maximum(4, f["median"]) - 1) / 5, 0, 1) * ramp(v, 18) * (f["median"] >= 0)
    spike = w["spike"] * np.maximum(32 * relative, 48 * ramp(v, 3 * w["velocity"], 4))
    turn = f["turn"] * w["turn"]
    def near(d):
        return np.clip(1 - (d / max(w["radius"], 1e-9)) ** 2, 0, 1) * (d >= 0) * (w["radius"] > 0)
    x, y = near(f["gateA"]), near(f["gateB"])
    motion = ramp(f["d"], 15) * ramp(v, 12)
    gate = motion * w["gate"] * np.where((f["same"] > 0) & (x*y > 0), 6*np.maximum(x, y),
                                            22*np.maximum(x, y) + 20*np.minimum(x, y))
    back = 40 * motion * w["back"] * f["backFit"] * 2 ** (-f["backT"]/w["halfLife"])
    mechanism = np.sort(np.stack([gate, back, w["zone"] * f["zone"]]), axis=0)
    positive = speed + displacement + spike + turn + np.minimum(44, mechanism[2] + .15*mechanism[1])
    rail = w["rail"] * f["rail"]
    normal = w["continuous"] * f["continuous"]
    raw = positive - (np.maximum(rail, normal) + .15 * np.minimum(rail, normal))
    return np.floor(np.clip(raw, 0, 100) + .5).astype(int)


def compact(node):
    if "leaf_value" in node:
        return node["leaf_value"]
    assert node["decision_type"] == "<="
    left, right = node["left_child"], node["right_child"]
    fraction = left.get("leaf_count", left.get("internal_count")) / node["internal_count"]
    return [node["split_feature"], node["threshold"], fraction, compact(left), compact(right)]



def split_sessions(pool, y, groups):
    # Choose the largest supported K, balancing groups without inspecting any scores.
    n = min(5, *(len(np.unique(groups[pool[y[pool] == cls]])) for cls in [False, True]))
    for k in range(n, 1, -1):
        chosen = None
        for seed in range(37, 49):
            splitter = StratifiedGroupKFold(n_splits=k, shuffle=True, random_state=seed)
            folds = [(pool[a], pool[b]) for a, b in splitter.split(pool, y[pool], groups[pool])]
            if any(len(np.unique(y[a])) < 2 or len(np.unique(y[b])) < 2 for a, b in folds):
                continue
            cost = sum(abs(y[b].mean() - y[pool].mean()) + abs(len(b)/len(pool)-1/k) for _, b in folds)
            if chosen is None or cost < chosen[0]:
                chosen = cost, folds
        if chosen:
            return chosen[1]
    return []


def fit(job, x, y, train, progress):
    # Refit both learners and their decision cutoffs using this fold's training sessions only.
    profile, keys = job["profile"], job["keys"]
    features = dict(zip(keys, x.T))
    train_data = {k: v[train] for k, v in features.items()}
    distance = features["d"]
    def cutoff(scores):
        return max(range(30, 81), key=lambda t: (evaluate(y[train], scores, t, distance[train]), -abs(60-t)))
    base = dict.fromkeys(job["weights"], 1.)
    base.update(velocity=profile["speed"], distance=profile["displacement"], radius=profile["radius"], halfLife=1800.)
    def trial(t):
        p = base.copy()
        for k in job["weights"]:
            if train_data[k].max() > 0:
                p[k] = t.suggest_float(k, .45, 1.65)
        p["velocity"] = t.suggest_float("velocity", base["velocity"]*.55, base["velocity"]*1.7)
        if base["distance"]:
            p["distance"] = t.suggest_float("distance", base["distance"]*.3, base["distance"]*3, log=True)
        if base["radius"] and train_data["gate"].max() > 0:
            p["radius"] = t.suggest_float("radius", base["radius"]*.25, base["radius"])
        if train_data["back"].max() > 0:
            p["halfLife"] = t.suggest_float("halfLife", 300, 5400, log=True)
        threshold = t.suggest_int("threshold", 30, 80)
        t.set_user_attr("p", p)
        if t.number % 20 == 0:
            progress(t.number)
        return evaluate(y[train], tuned(train_data, p), threshold, distance[train])
    search = optuna.create_study(direction="maximize", sampler=optuna.samplers.TPESampler(seed=32))
    search.enqueue_trial({**base, "threshold":profile["threshold"]})
    search.optimize(trial, n_trials=100)
    tuning = search.best_trial.user_attrs["p"]
    optimized = tuned(features, tuning)
    params = dict(objective="binary", metric="binary_logloss", learning_rate=.09,
                  num_leaves=7, max_depth=3, min_data_in_leaf=max(2, len(train)//60),
                  lambda_l2=1., seed=46, verbosity=-1, deterministic=True, force_col_wise=True, num_threads=2)
    model = lgb.train(params, lgb.Dataset(x[train], label=y[train].astype(int)), num_boost_round=48)
    tree = np.floor(model.predict(x, num_threads=2)*100 + .5).astype(int)
    return tuning, model, optimized, tree, cutoff(optimized[train]), cutoff(tree[train])


def main():
    job = json.load(sys.stdin)
    profile = job["profile"]
    rows = job["rows"]
    x = np.asarray([r["x"] for r in rows], dtype=np.float64)
    y = np.asarray([r["y"] for r in rows], dtype=bool)
    groups = np.asarray([r["group"] for r in rows])
    test = np.flatnonzero([r["test"] and not r["challenge"] for r in rows])
    challenge = np.flatnonzero([r["challenge"] for r in rows])
    pool = np.flatnonzero([not r["test"] for r in rows])
    if len(pool) < 20 or min(y[pool].sum(), (~y[pool]).sum()) < 4:
        send(error="请继续标注，训练至少需要 20 条有效样本，正常移动和传送各至少 4 条。盲测和无法确定不参与拟合。")
        return
    if len(np.unique(groups[pool])) < 3:
        send(error="请再标注其他玩家或时段的轨迹，训练至少需要 3 个会话。")
        return
    folds = split_sessions(pool, y, groups)
    if not folds:
        send(error="每种类别至少要分布在两个会话中，请再标注其他玩家或时段的正常移动和传送。")
        return
    assert not set(groups[np.r_[test, challenge]]).intersection(groups[pool])
    assert np.array_equal(np.sort(np.concatenate([v for _, v in folds])), pool)
    features = dict(zip(job["keys"], x.T))
    distance, velocity = features["d"], features["v"]
    fast = velocity > profile["speed"]
    difficult = ((fast != y) | (np.abs(velocity-profile["speed"]) <= .2*profile["speed"]) |
                 (features["linked"] > 0) | (features["gate"] > 0) |
                 (features["zone"] > 0) | (features["back"] > 0))
    hard = pool[difficult[pool]]
    scores = dict(manual=np.asarray([r["score"] for r in rows]), speed=fast.astype(int)*100,
                  tuned=np.zeros(len(y), dtype=int), tree=np.zeros(len(y), dtype=int))
    cuts = {m:np.full(len(y), profile["threshold"], dtype=int) for m in scores}
    # Binary speed predictions use a strict comparison above. AP uses raw speeds.
    cuts["speed"].fill(50)
    def run_fit(train, i, title):
        def progress(n):
            send(progress=16 + int((i + n/100)*78/(len(folds)+1)), message=title)
        return fit(job, x, y, train, progress)
    for i, (train, val) in enumerate(folds):
        assert not set(groups[train]).intersection(groups[val])
        _, _, opt, tree, t1, t2 = run_fit(train, i, f"交叉验证 · 第 {i+1} / {len(folds)} 组")
        scores["tuned"][val], scores["tree"][val] = opt[val], tree[val]
        cuts["tuned"][val], cuts["tree"][val] = t1, t2

    # Only the refit on all development sessions is saved and used on blind rows.
    tuning, model, optimized, tree, t1, t2 = run_fit(pool, len(folds), "用全部开发样本训练最终版本")
    held = np.r_[test, challenge]
    for key, values, threshold in [("tuned", optimized, t1), ("tree", tree, t2)]:
        scores[key][held] = values[held]
        cuts[key][held] = threshold
    send(progress=95, message="核对盲测、困难样本和速度基准")
    thresholds = dict(manual=profile["threshold"], tuned=t1, tree=t2, speed=profile["speed"])
    def report(m, ix):
        return evaluate(y[ix], scores[m][ix], cuts[m][ix], distance[ix], ix,
                        velocity[ix] if m == "speed" else None)
    results = {
        m:dict(threshold=thresholds[m], validation=report(m, pool), test=report(m, test),
               challenge=report(m, challenge), hard=report(m, hard),
               foldScores=[evaluate(y[b], scores[m][b], cuts[m][b], distance[b]) for _, b in folds])
        for m in scores
    }
    speed = results.pop("speed")
    winner = max(results, key=lambda m:results[m]["validation"]["objective"])
    send(result=dict(tuning=tuning, train=len(pool), groups=len(np.unique(groups[pool])),
                     evaluation=dict(folds=len(folds), speed=speed),
                     trees=[compact(t["tree_structure"]) for t in model.dump_model()["tree_info"]],
                     importance=model.feature_importance(importance_type="gain").tolist(), results=results, winner=winner),
         verify=[optimized.tolist(), tree.tolist()])


if __name__ == "__main__":
    main()
