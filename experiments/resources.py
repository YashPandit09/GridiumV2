"""Sample process families on one local host. Supply root process IDs as JSON."""
import json
import sys
import time
import psutil

roots = json.loads(sys.argv[1])
previous = {}
while True:
    sample = {"time": round(time.time()*1000), "available": psutil.virtual_memory().available}
    for name, pid in roots.items():
        root = psutil.Process(pid)
        processes = [root, *root.children(recursive=True)]
        rss = cpu = 0
        for process in processes:
            try:
                rss += process.memory_info().rss
                times = process.cpu_times()
                total = times.user + times.system
                if process.pid in previous:
                    cpu += total - previous[process.pid]
                previous[process.pid] = total
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue
        sample[name] = [rss, round(cpu, 4)]
    print(json.dumps(sample), flush=True)
    time.sleep(5)
