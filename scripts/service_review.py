"""Read-only weekly queue. Never reproduce user text in Actions summaries."""
import datetime as dt
import json
import subprocess


def report(items, now):
    queues = {"오류": [], "제안": [], "기타 문의": [], "PR": []}
    for item in items:
        if "pull_request" in item:
            kind = "PR"
        elif item["title"].startswith(("[오류]", "[BUG]")):
            kind = "오류"
        elif item["title"].startswith("[제안]"):
            kind = "제안"
        else:
            kind = "기타 문의"
        created = dt.datetime.fromisoformat(item["created_at"].replace("Z", "+00:00"))
        queues[kind].append(((now - created).days, int(item["number"])))

    lines = ["## 이번 주 미해결 목록", "", "접수 후 경과일 기준 · 오래된 순으로 각 10건까지 표시", ""]
    for kind, rows in queues.items():
        rows.sort(reverse=True)
        old = sum(days >= 7 for days, _ in rows)
        links = ", ".join(f"[#{n}](https://github.com/lostmostcost/LearningXXX/issues/{n}) ({days}일)" for days, n in rows[:10])
        lines.append(f"- {kind} {len(rows)}건 (7일 이상 {old}건) {links}".rstrip())
    lines.extend(["", "새 신고까지 모두 열어 중단 위험을 먼저 확인하고, 다음 배포 후보와 보류 사유를 ROADMAP에 반영하세요."])
    return "\n".join(lines)


if __name__ == "__main__":
    pages = subprocess.check_output([
        "gh", "api", "--paginate", "--slurp", "repos/{owner}/{repo}/issues?state=open&per_page=100"
    ], text=True)
    print(report((row for page in json.loads(pages) for row in page), dt.datetime.now(dt.timezone.utc)))
