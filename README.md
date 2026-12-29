# Agent Fleet

Agent Fleet chạy một đội agent Claude Code trên máy bạn để làm task. Đội gồm supervisor, planner, developer theo từng repo và reviewer. Bạn đưa yêu cầu. Claude giúp viết thành task đúng chuẩn và đưa vào hàng đợi. Agent tự kéo task về làm cho tới khi đạt goal, có bằng chứng, rồi mở pull request. **Bạn chỉ duyệt và merge.**

Tài liệu này có ba phần: [bắt đầu nhanh](#bắt-đầu-nhanh), [hiểu hệ thống](#hiểu-hệ-thống) và [dùng hằng ngày](#dùng-hằng-ngày).

---

## Bắt đầu nhanh

![Vòng đời một task: bạn giao việc, agent kiểm tra, lập plan, làm, kiểm chứng, review, mở PR; bạn chỉ trả lời khi được hỏi, duyệt plan rủi ro cao và merge](docs/images/task-lifecycle.svg)

Ô tím là việc của bạn. Mọi ô xanh agent tự chạy, kể cả vòng sửa lại khi trượt kiểm hoặc bị review chặn.

**Lần đầu:** cài xong là dùng được ngay. App mang sẵn 5 agent (Supervisor, Planner, Developer, Reviewer, Deep reviewer), 3 workflow theo rủi ro (Quick, Standard, High risk) và tự cài các skill mặc định vào `~/.claude/skills`.

1. **Cài app** từ trang [Releases](https://github.com/kaii193/agent-fleet/releases) rồi mở lên và thêm repository. Muốn giao việc từ Claude thì thoát hẳn Claude Desktop (khay hệ thống → Quit), rồi trong thư mục repo này chạy:
   ```
   node scripts/install.mjs
   ```
   Lệnh này nối Claude Code và Claude Desktop với fleet, thêm các skill tuỳ chọn, và báo thiếu gì (Node 24, `claude`, `gh`). Xong thì mở lại Claude Desktop. Chi tiết và cách làm tay ở [Cài đặt](#cài-đặt-một-lần).
2. **Dạy fleet cách sản phẩm chạy** (nên làm khi sản phẩm cần service, tài khoản thử hoặc nhiều repository). Trong Claude Code, gõ *"setup agent fleet"* để chạy skill `af-setup`. Skill đăng ký repo, ghi vào `AGENTS.md` cách cài, chạy, kiểm và đăng nhập từng service, điền `team.json`, rồi chạy preflight. Agent chỉ chứng minh được những gì nó chạy được, nên với sản phẩm như vậy, bỏ bước này thì task dễ kẹt ở "not met".
3. **Giao một task nhỏ để thử**, ví dụ *"endpoint health trả về version"*, rồi theo nó tới khi xong và xem mỗi tiêu chí có bằng chứng riêng chưa. Repository chưa cấu hình gì thì kết quả nằm ở [nhánh local](#repo-và-nhánh-đích), chưa có pull request.

**Mỗi lần giao việc:**

1. **Mở app** (app bật daemon). Daemon tắt thì Claude không tạo được task.
2. **Nói với Claude việc cần làm**, kèm repo, nhánh và số issue nếu có:
   > Form đăng ký mvp phải báo lỗi khi email sai định dạng, trước khi gọi API. Repo mvp, nhánh dev, issue #123.
   Mới chỉ có ý tưởng, chưa có plan? Nói *"brainstorm: <yêu cầu>"*. Skill `af-brainstorm` cùng bạn chọn cách làm, chốt output mong đợi bằng ví dụ, kiểm task có chạy xong được không, rồi mới chuyển sang bảng nháp.
3. **Đọc bảng nháp Claude đưa ra**: tiêu đề, loại task, tiêu chí "Done when", cách chứng minh từng tiêu chí, rủi ro. Sửa chỗ sai, rồi trả lời **"ok tạo"**. Việc chưa muốn làm thì nói *"chưa làm"*: task vào On hold, khi nào muốn chạy thì kéo sang Queued.
4. **Đi làm việc khác.** Hỏi *"fleet đang thế nào"* khi muốn biết tình hình. Claude báo những việc cần bạn trước.
5. **Làm các ô tím:** trả lời Needs input trong chat, duyệt plan trong app nếu workflow của bạn bật chờ duyệt, làm các việc setup trong cột **Needs you** rồi bấm **Confirm setup is done**. PR Reviewer Worker ở chế độ *merge* tự merge; worker tắt hoặc không phụ trách repo đó thì bạn merge. Merge xong, task phụ thuộc tự chạy.

Một task tốt nhỏ (một kết quả, PR đọc được trong một lần), và mỗi tiêu chí chỉ ra được bằng chứng: ảnh màn hình, request và response, hoặc output của một lệnh. Chi tiết ở [Một goal tốt](#một-goal-tốt).

---

## Hiểu hệ thống

### Các thành phần

```mermaid
flowchart LR
  you([Bạn]) -->|yêu cầu| desktop[Claude Desktop / Claude Code]
  desktop -->|MCP: create_task, get_task...| daemon
  app[App Agent Fleet] <-->|named pipe| daemon[(Daemon)]
  daemon -->|chạy claude -p trong worktree| agents[Agent: supervisor, plan, dev, review]
  agents -->|push nhánh + gh pr create| github[(GitHub PR)]
  github -->|bạn merge| you
  team[gofind-method/agent-fleet/team.json] -->|đội, workflow, repo| daemon
```

| Thành phần | Ở đâu | Vai trò |
|---|---|---|
| **Daemon** | `packages/daemon` | Bộ não: giữ hàng đợi task, chạy agent, kéo task, mở PR, quét định kỳ. Chạy nền, không cần mở app. |
| **App** | `packages/app` (Electron) | Xem bảng task, duyệt plan, xem log run, cấu hình đội. Đóng app thì daemon vẫn chạy. |
| **MCP server** | `packages/mcp` | Cho Claude Desktop và Claude Code tạo, theo dõi task. Chỉ tạo và đọc, **không duyệt được**. |
| **Cấu hình đội** | Trong app, hoặc `team.json` (không bắt buộc) | Agent, skill, workflow, repo và cách đưa code vào repo. Để trong file thì sửa qua PR như code. |
| **Skill** | Nguồn ở `skills/` của repo này, kèm trong bộ cài; app cài bản mặc định vào `~/.claude/skills` | Cách agent làm việc, và cách Claude viết task (`af-write-requirement`, `af-fleet-task`). Cài và cấu hình một workspace mới bằng skill `af-setup`. Danh sách ở [`skills/README.md`](skills/README.md). |

Dữ liệu (trạng thái, log, báo cáo) nằm ở `%LOCALAPPDATA%\agent-fleet\`.

### Vòng đời một task

```mermaid
flowchart LR
  create([Tạo task]) --> checking[Supervisor kiểm tra ngay]
  create -->|"chưa làm"| hold[On hold]
  hold -->|bạn kéo sang Queued| checking
  checking -->|đạt| backlog[Queued · Ready]
  checking -->|chưa rõ| needs[Needs input]
  needs -->|bạn bổ sung| checking
  backlog -->|tới lượt| plan[Planning]
  plan -->|workflow bật chờ duyệt| approve[Chờ bạn duyệt plan]
  approve --> dev
  plan --> dev[Developing: lặp tới khi đạt goal]
  dev --> review[Reviewing]
  review -->|chặn| dev
  review -->|ổn| pr[Mở PR → Done]
  pr -->|bạn merge| merged((Pull request của task phụ thuộc được merge tiếp))
```

1. **Tạo task là cho làm.** Supervisor **kiểm ngay** lúc tạo. Task đạt thì vào **Queued** với nhãn **Ready**, chưa đạt thì vào **Needs you** kèm lý do. Nói *"chưa làm"* lúc tạo (MCP `hold: true`, hoặc ô **Not yet** trong form) thì task vào **On hold**: không kiểm, không chạy. **Kéo thẻ On hold sang Queued** (hoặc bấm **Start**) thì task được kiểm rồi chạy, **kéo về On hold** (hoặc bấm **Put on hold**) để hoãn. Vì vậy mọi task ở Queued đều đã được kiểm. Task phụ thuộc nhau phải đi cùng nhau:
   - Start C mà C cần B và A còn On hold thì app hỏi *"start cùng A, B, C?"*. Đồng ý thì cả nhóm đi, Huỷ thì không task nào di chuyển.
   - Đưa B về On hold mà C đang chờ B ở Backlog thì C phải về cùng.
   - Daemon từ chối nhóm thiếu, nên không lách được.

   Task đang On hold vẫn sửa được.
2. **Queued.** Task đã kiểm, chờ đến lượt. Ưu tiên cao chạy trước (P0 → P3). Task có `depends_on` chạy ngay khi task trước **xong**, trên nhánh của PR còn mở đó. Nó chỉ chờ **merge** khi bật "chờ merge" (`wait_for_merge`), khi khác repository, khác nhánh đích, hoặc khi phụ thuộc hai PR không nối nhau.
3. **Supervisor kiểm tra** (lúc tạo, hoặc lúc rời On hold). Task phải có kết quả rõ ràng và kiểm được bằng lệnh agent được chạy. Repo bắt buộc liên kết issue (mvp) thì task phải có `#số`. Thiếu thì task vào **Needs input**, kèm lý do. Đủ thì supervisor chấm rủi ro và đặt sẵn tiêu đề commit theo chuẩn của repo.
4. **Workflow theo rủi ro:**

   | Rủi ro | Workflow | Các bước |
   |---|---|---|
   | Thấp (docs, sửa nhỏ, test) | Quick | plan → dev → review |
   | Vừa (logic thường, cache, config) | Standard | plan → dev → review |
   | Cao (auth, thanh toán, migration, contract, CI) | High risk | plan → dev → review sâu |

   Task nào cũng được lập plan trước, kể cả khi workflow không khai báo bước plan (Quick). Đội mặc định không dừng chờ duyệt ở bước nào; muốn duyệt plan rủi ro cao thì bật **Wait for me to approve the plan** ở bước Plan của workflow High risk.

5. **Dev lặp theo goal.** Agent làm, tự chạy lệnh kiểm, và chỉ dừng khi một bộ kiểm riêng xác nhận goal đã đạt. Mặc định tối đa 8 vòng, chỉnh theo từng task (`goal_rounds`).
6. **Kiểm chứng và review.** Daemon tự chạy gates của repo và các lệnh nghiệm thu của task. Một verifier không biết gì về lượt chạy của dev tái hiện lại từng tiêu chí; riêng tiêu chí chỉ hứa không hỏng gì khác, hoặc bộ test và gates vẫn pass, và lấy đúng gates của repo làm bằng chứng thì Agent Fleet tự chạy và tự chấm, không giao cho dev hay verifier. Gates trong bằng chứng phải chạy đủ mọi lệnh kiểm mà tiêu chí nhắc tới (lint, typecheck, bộ test, hoặc mọi lệnh kiểm); thiếu một lệnh thì dev và verifier vẫn phải chứng minh tiêu chí đó. Tiêu chí hứa hành vi mới thì cần bằng chứng riêng: gate đã pass sẵn nên bị báo ngay lúc nhận task, và verifier vẫn phải tự kiểm hành vi đó. Bộ test khác như `pnpm test:e2e` chỉ được tính khi chính nó là một gate. Trượt kiểm, hoặc review chặn, thì dev sửa tiếp trong cùng worktree: mặc định tối đa 20 vòng (mỗi repo đặt được 1–30), và dừng sớm khi cùng một lỗi lặp lại 3 vòng liên tiếp. Mỗi task có file `proof.md` ghi goal, lệnh đã chạy kèm kết quả, và kết luận review.
7. **Mở PR.** Agent đẩy nhánh `<type>/<slug>-<id>` và mở PR vào nhánh đích. Thân PR có `Closes #N` hoặc `Refs #N` và proof. Task chuyển **Done**. Việc cần người làm có một trong ba nhãn: `[before-merge]` là setup phải xong trước, hiện thành ô chưa tick và chặn merge tới khi người xác nhận (agent không gỡ được); `[after-merge]` nằm ở mục "Làm sau khi merge (không chặn merge)"; `[note]` chỉ để đọc. Dòng không có nhãn vẫn được đoán theo câu chữ như trước. Ai merge tuỳ **PR Reviewer Worker** (bật trong tab **Workers**): ở chế độ *shadow* nó chỉ nói nó sẽ làm gì và bạn merge; ở chế độ *merge* nó tự squash-merge PR khi review sạch, CI qua, không conflict và mọi ô chặn merge đã tick. Review có điểm dừng: từ lần review thứ hai của một PR, chỉ lỗi nặng (mất code, mất hoặc sai dữ liệu, sai giá hoặc số tiền, lộ khoá bí mật, app không mở được hoặc luồng chính hỏng, phát hành sai phiên bản, hỏng test hoặc CI, đúng tình huống lỗi lần trước vẫn xảy ra) mới chặn merge. Các lỗi Important còn lại được gom vào đúng một task làm sau, tạo ở On hold trước khi merge, kể cả khi PR chờ bạn merge, và ở lại đó tới khi bạn cho chạy; không tạo được task thì PR không tự merge và báo cần bạn. Mỗi PR chỉ được một task sửa theo review và một task sửa CI (task gỡ conflict không tính, tổng tối đa ba task); vẫn hỏng, hoặc review và sửa đã tốn quá 15 USD, thì worker dừng, và PR chuyển sang cột **Agents stuck**. Các PR cùng nhánh đích sửa chung file được review và sửa lần lượt, PR cũ trước; PR đã sẵn sàng thì merge luôn.

### Repo và nhánh đích

Repository **chưa cấu hình gì** thì task vẫn chạy tới xong và gom kết quả vào một nhánh local `fleet/<thời điểm>` trong repository đó, không đẩy gì ra ngoài. Muốn Agent Fleet mở pull request, đặt `landing` là `pr` (hoặc `pr-auto-merge`) cho repository đó trong `team.json`. Ghi rõ `landing: "local"` thì task bị giữ lại lúc nhận, trừ khi tắt `antiStuck.handoverGate`.

Cấu hình trong `team.json`, mục `repositories`:

| Repo | Đưa code vào | Nhánh đích mặc định | Nhánh khác được chọn |
|---|---|---|---|
| mvp | PR | `main` | `dev` |
| gf-assistant-server | PR | `dev` | — |
| gofind-brd | PR | `main` | — |
| gofind-method | PR | `main` | — |

### Agent được chạy lệnh gì

Agent dev chạy được các lệnh trong `allowedCommands` của nó; Developer mặc định có `*`, nghĩa là mọi lệnh. Các lệnh git và `gh` mà Agent Fleet tự làm luôn bị cấm; công cụ đọc và sửa file của agent bị chặn với `.env`, và prompt cấm agent đọc file này. Lệnh shell thì không bị chặn với `.env`. **Goal của task phải kiểm được bằng những lệnh này**, nếu không agent sẽ lặp mãi mà không chứng minh được.

| Repo | Agent dev | Lệnh được chạy |
|---|---|---|
| mvp | `mvp-dev` | `pnpm lint`, `pnpm check`, `pnpm nx test`, `pnpm test:scripts` |
| gf-assistant-server | `assistant-dev` | `.venv/Scripts/python -m pytest` |
| gofind-method | `method-dev` | `node tools/validate-skills.js` |
| gofind-brd | `brd-writer` | (không có, goal phải kiểm được bằng cách đọc file) |

### Chống kẹt: task xong, hoặc dừng sớm kèm báo cáo

![Chống kẹt: cổng giao việc chặn task chưa đủ điều kiện; qua cổng, mỗi vòng developer làm dưới mắt watchdog, Agent Fleet tự kiểm, ghi sổ và chấm; có tiến triển thì vòng sau, không tiến triển thì thu hẹp và đổi model, đoán mò thì về bản tốt nhất và chẩn đoán trước; kết cục là PR xong, PR nháp, tự chờ rồi thử lại, hoặc dừng ở cổng](docs/images/anti-stuck.svg)

Thiết kế ở `docs/design/phase-3-finish-or-stop.md`. Mỗi vòng (làm + kiểm), daemon tự ghi lại từ bên ngoài: code có đổi không, tiêu chí nào đạt, lỗi nào lặp lại. Developer vẫn được chạy mọi lệnh trong worktree của nó.

**Nguyên tắc: chỉ dừng trước khi giao, đã chạy thì không dừng chờ người.** Task bị dừng chờ bạn chỉ ở bước nhận (cổng giao việc). Task chỉ qua cổng khi:

- có ít nhất một tiêu chí dưới "Done when:" (hoặc có goal);
- lệnh nghiệm thu chạy được trên nhánh đích, service sẵn sàng (`readyChecks`);
- repo merge bằng PR, để khi hết ngân sách phần đã làm thành PR nháp thay vì chờ bạn;
- Task Rescue Worker đang bật ở chế độ merge;
- developer của repo được phép chạy các lệnh nghiệm thu.

Thiếu điều nào thì task dừng ở cổng, `stop.md` ghi rõ thiếu gì; sửa xong bấm Start là task qua cổng lại. Repo chấp nhận việc task chờ người sau khi giao (ví dụ repo merge thẳng không qua PR) thì đặt `antiStuck.handoverGate: false`. Khi đã chạy:

- **Ngân sách cả task**: mặc định 8 vòng, 6 giờ. Retry, chẩn đoán hay rescue đều không reset bộ đếm. Hết ngân sách thì phần đã làm được mở thành **PR nháp**, kèm ô "Task chưa xong" ghi rõ còn thiếu gì. Repo không dùng PR thì task dừng chờ bạn; bấm Start là được thêm 4 vòng.
- **Phát hiện kẹt**: vòng chỉ tính là tiến triển khi có tiêu chí mới đạt hoặc gặp lỗi mới. Vòng đầu không tiến triển: vòng sau chỉ làm một tiêu chí. Vòng thứ hai: đổi model (nếu đặt `escalationModel`). Rồi chẩn đoán một lần, rồi mở PR nháp. Code quay về trạng thái cũ cũng vậy.
- **Bị chặn khi đang chạy** (developer báo `Goal: blocked — …`, service chết, lệnh bị từ chối): task tạm chờ và tự thử lại mỗi 15 phút, tối đa 8 lần, rồi mới chờ bạn. Lỗi tạm thời (`ECONNREFUSED`, 429) thì chạy lại ngay trong vòng.
- **Agent kẹt ngay trong lượt chạy** (watchdog): cùng một lệnh lỗi giống nhau 5 lần, 30 phút làm mà code không đổi, quá 90 phút một lượt, hoặc im 20 phút thì lượt đó bị kết thúc. Task không dừng: vòng đó tính là không tiến triển, vòng sau mở phiên mới và được báo phiên trước kẹt ở đâu. Thời gian chờ lệnh chạy nền không bị tính. Cấu hình ở `antiStuck.watchdog`.
- **Sửa code liên tục mà không tiến gần hơn**: sau khi một test fail, 45 phút sửa mà không check nào tốt lên (không lệnh nào từ fail thành pass, số test fail không giảm, lỗi build không chuyển thành lỗi test) thì lượt bị cắt, dù file vẫn đổi. Code quay lại bản cũ hai lần cũng vậy. Giữa các vòng, hai vòng liền chỉ ra lỗi mới mà không đạt thêm tiêu chí cũng tính là không tiến triển. Khi đó: code về bản tốt nhất, chẩn đoán chạy trước (chỉ đọc, tìm nguyên nhân gốc), vòng sau đọc danh sách "đã thử, không được" mà daemon tự rút từ log. Chẩn đoán ra lỗi đề bài thì mở PR nháp kèm câu hỏi; lỗi môi trường thì chờ rồi thử lại. Task đạt một phần thì phần đạt thành PR nháp, phần còn lại thành task mới đang giữ.
- **Không phụ thuộc sweep**: một bộ canh chạy mỗi phút, tự kết thúc lượt kẹt và tự thử lại task đến hạn, kể cả khi tắt sweep. Daemon khởi động lại thì agent và lệnh con mà daemon cũ bỏ lại bị kết thúc trước, nên không có hai agent cùng sửa một worktree; chưa chắc agent cũ đã dừng thì task chờ và thử lại mỗi 30 giây.
- **Tắt rồi mở lại Agent Fleet**: bước lập kế hoạch, code, review hay chẩn đoán đang dở được nối lại đúng phiên, đúng worktree, trên chính lượt chạy đó, nên không tính thêm vòng và không tính thời gian lúc tắt. Agent được báo là nó bị ngắt và phải xem lại worktree trước khi làm tiếp. Mất phiên, mất worktree, nối bị lỗi hoặc đã nối 3 lần thì bước chạy lại từ đầu, code đang dở được giữ nếu worktree còn, lý do ghi trên lượt chạy cũ. Task do người dừng hoặc đang On hold thì không tự chạy.
- **Câu hỏi** (`Question: … — assumed: … — impact: low|high|owner`) không bao giờ làm task dừng: developer đi theo giả định, PR liệt kê trong "Assumptions the developers made", và lượt review code tự xét từng lựa chọn. Chỉ lựa chọn về tiền, dữ liệu đã lưu hoặc quyền mới cần bạn: tất cả gom thành một ô phải tích trước khi merge.
- **Review trả lại cùng một lỗi**: với lỗi ngoài tiêu chí, người review ghi kèm một lệnh tái hiện (`Chạy lại:`). Agent Fleet tự chạy lệnh đó trên bản sửa; còn fail thì trả lại ngay, chưa tốn lượt review. Lỗi ở cùng một file bị trả lại lần 2 thì không vá tiếp: chẩn đoán tìm nguyên nhân gốc và vòng sau chạy model mạnh hơn. Lần 3 thì dừng, kèm một câu nêu lỗi, nguyên nhân và đề xuất.
- **Giữ ngữ cảnh giữa các vòng**: `rounds.md` (sự thật daemon ghi) và `handoff.md` (ghi chú bàn giao của developer) trong thư mục task. Verifier không đọc hai file này.
- **Giữ bản tốt nhất**: gate từng pass nay fail thì code được đưa về vòng tốt nhất trước đó.
- **Trước khi chạy**: lệnh nghiệm thu được chạy thử trên nhánh đích; không chạy được thì task dừng ngay, đã pass sẵn thì chỉ ghi chú cho developer và verifier.
- **Tránh giẫm nhau**: hai task cùng sửa `openapi.yaml`, `ERD.md` hay migration thì task sau chờ task trước xong.

**Thế nào là xong.** Task chỉ được báo xong khi: QC ghi Đạt cho từng tiêu chí kèm một lệnh, và Agent Fleet tự chạy lại lệnh đó thấy pass (không lệnh hoặc không chạy lại được thì PR có ô "Kiểm tay" cho bạn); lệnh nghiệm thu do chính Agent Fleet chạy (script đo khai báo trong `antiStuck.protectedPaths` mà developer sửa sẽ bị đặt lại như trên nhánh đích; file khác mà lệnh nghiệm thu nhắc tới thì giữ nguyên và thành ô để bạn xem); gate không hỏng; test, CI hay fixture có sẵn bị sửa, hoặc thêm mock/fake, thì PR có ô để bạn xem; và ở cổng, yêu cầu có phần nào không tiêu chí nào phủ thì task dừng ở cổng. Chỉ task chứng minh đủ mới được tự merge. Riêng kết quả kiểm "chưa đạt" của một task đã dừng không giữ PR nữa khi PR đã có commit mới hơn, commit đó được agent review sạch và CI xanh; các điều kiện khác vẫn giữ nguyên. Sau khi merge, báo cáo sweep đếm trong 7 ngày: PR merge nguyên như Agent Fleet để lại, PR bạn phải thêm commit, task bị mở lại.

**Cổng nằm ngay trong chat giao việc.** Khi bạn giao việc qua Claude, Claude soát đề bài cùng bạn (mỗi tiêu chí phải kèm `— Proof: …` hoặc `(kiểm tay)`), lên lệnh chứng minh, rồi gọi `check_task`: Agent Fleet chạy phần kiểm của nó trên bản nháp, chưa tạo gì. Có thiếu sót thì Claude hỏi bạn ngay trong chat; sạch rồi mới `create_task`, và task vào hàng đợi luôn, không chờ supervisor. Nghiệm thu: QC chạy Proof của từng tiêu chí, lưu nguyên đầu ra thật thành tệp trong thư mục `qc/` của task và chấm trên tệp đó; tiêu chí QC ghi Đạt mà không có tệp thì tính là chưa đạt.

**Bớt lãng phí, thêm review code.** Vòng nào gate hay lệnh nghiệm thu fail thì bỏ qua QC, đưa lỗi thẳng cho developer. QC chỉ kiểm lại tiêu chí chưa đạt hoặc có lệnh chứng minh chạy lại không còn pass, rồi kiểm đủ một lần cuối trước khi xong. Lệnh trùng trong một vòng chỉ chạy một lần. QC đạt hết thì có một lượt review code (nên dùng model khác developer, `antiStuck.codeReviewModel`) trước khi mở PR. Mỗi task có trang **Tóm tắt** trong app: đang ở đâu, đã dùng bao nhiêu, từng tiêu chí, còn việc gì cho bạn.

**Lỗi đề bài sửa ở cổng.** Người chỉ có mặt lúc giao việc, nên lỗi đề bài phải bị bắt trước khi giao. Ở cổng, supervisor đọc repo và soát đề bài: tiêu chí không kiểm được, tiêu chí mâu thuẫn nhau hoặc với lệnh nghiệm thu, đề bài giả định sai về code, việc máy này không làm được, quyết định lớn chưa ai trả lời. Mỗi tiêu chí được lên sẵn một lệnh chứng minh và chạy thử trên nhánh đích: lệnh phải chạy được và fail (vì tính năng chưa có). Tiêu chí không có lệnh, hoặc lệnh pass sẵn, thì task dừng ở cổng, trừ khi bạn thêm `(kiểm tay)` ở cuối dòng. Mọi câu hỏi gom trong một `stop.md`; bạn trả lời hoặc sửa task là nó tự qua cổng lại. Lỗi đề bài nào vẫn lọt qua cổng được báo cáo sweep đếm, để siết cổng.

Đo lời hứa "đã giao thì không dừng": `node scripts/handover-report.ts` liệt kê task đang chờ người sau khi giao, theo lý do; lý do ngoài danh sách cho phép làm lệnh trả về lỗi. Để PR nháp không bị merge khi còn việc dở, chép `templates/github/agent-fleet-person-todos.yml` vào `.github/workflows/` của repo và đặt check "Agent Fleet: việc cần người" là bắt buộc trong branch protection.

Khi kết thúc sớm, task có `stop.md`: tiêu chí đạt/chưa, đã tiêu bao nhiêu, vì sao dừng, bạn làm gì tiếp. Cấu hình theo từng repo trong `team.json`, mục `antiStuck` (xem ví dụ trong design doc). `"policy": "shadow"` chỉ ghi lại "lẽ ra làm gì" vào `anti-stuck-shadow.md` mà không dừng thật.

### Sweep: đợt quét mỗi 5 phút

Daemon tự quét bằng code có sẵn, không gọi agent nên không tốn tiền:

- **Run treo:** không có hoạt động 20 phút thì bị dừng, slot được nhả ra.
- **Task lỗi tạm thời** (crash, hết lượt, treo) được đưa về Backlog **một lần**. Task do người dừng, goal không đạt, review chặn hay PR bị đóng thì không làm lại.
- **Task bị chặn:** task chờ một task đã fail, bị từ chối, hoặc do Agent Fleet tự đóng vì pull request đã merge hay đã đóng.
- **Task chờ bạn quá 2 giờ:** Needs input, hoặc chờ duyệt plan.
- **PR cần xem:** mở quá 24 giờ, hoặc CI đỏ. Sweep **chỉ báo**, không sửa và không merge.

Xem báo cáo ở tab **Tasks** của app (bấm dòng **Running now · Sweep** để mở, trong đó có nút **Sweep now** để quét ngay), hỏi Claude *"fleet đang thế nào"*, hoặc đọc file trong `%LOCALAPPDATA%\agent-fleet\sweeps\`.

---

## Cài đặt (một lần)

Cần Node 24+ trên PATH (daemon và MCP server chạy bằng `node`), Claude Code CLI (`claude`) đã đăng nhập, và `gh` đã đăng nhập (để mở PR).

1. **Cài app**, một trong hai cách:
   - **Từ bản release (khuyên dùng):** tải `Agent-Fleet-Setup-<version>.exe` ở trang [Releases](https://github.com/kaii193/agent-fleet/releases) rồi chạy. App cài vào `%LOCALAPPDATA%\Programs\Agent Fleet` và có shortcut ở Start Menu. Bản cài chưa ký số nên SmartScreen hỏi ở lần đầu: **More info → Run anyway**. Daemon và MCP server nằm sẵn trong bản cài, ở `resources\services\daemon.mjs` và `resources\services\mcp.mjs`.
   - **Từ source:** chạy `pnpm install` trong thư mục repo, rồi mở app bằng `pnpm dev`.
2. **Nối Claude và cài skill tuỳ chọn:** app tự cài skill mặc định khi mở. Trong thư mục repo này chạy `node scripts/install.mjs` (thêm `--dry-run` để xem trước, không ghi gì). Lệnh này:
   - cài thêm các skill tuỳ chọn và cập nhật mọi skill `af-*` trong `~/.claude/skills`; skill bạn đã sửa hoặc không rõ nguồn gốc được giữ nguyên;
   - đăng ký MCP server `agent-fleet` cho Claude Code (phạm vi user) và ghi vào mọi `claude_desktop_config.json` tìm thấy (giữ bản cũ ở `.bak`);
   - dùng MCP server của bản cài nếu có, không thì bản source (`--source` để ép dùng source).
   Chạy lại mỗi khi skill trong repo đổi; chạy nhiều lần không sao. Muốn làm tay thì xem [Kết nối Claude Desktop](#kết-nối-claude-desktop).
3. **Mở app.** App tự khởi động daemon nếu daemon chưa chạy.
4. **Thêm repo:** tab **Fleet** → **+ Repository**, thêm từng repo cần dùng (mvp, gf-assistant-server, gofind-method, gofind-brd). Tên thư mục repo phải khớp với tên trong `team.json`.
5. **Gắn file cấu hình đội (không bắt buộc):** đội mặc định dùng được ngay. Muốn giữ đội trong file để sửa qua PR: tab **Agents** → **Store in a file** (hoặc **Change**) → nhập đường dẫn tới `team.json` → **Use this file**. Daemon tự nạp lại mỗi khi file đổi.
6. **(Nên làm) Cho daemon tự chạy khi đăng nhập Windows**, để hàng đợi chạy cả khi bạn không mở app. Với bản cài, chép shortcut **Agent Fleet** vào thư mục Startup (`shell:startup`). Với bản source:
   ```
   powershell -ExecutionPolicy Bypass -File scripts\register-autostart.ps1
   ```
   Gỡ: `scripts\unregister-autostart.ps1`.

### Cập nhật app

App tự kiểm tra bản mới trên GitHub lúc mở và 4 giờ một lần. Khi có bản mới, đầu trang hiện nút **Update <phiên bản>**; bấm vào để xem nội dung thay đổi rồi bấm **Update**. Muốn kiểm tra ngay: tab **Agents → Check for updates**. App không tự cài khi bạn chưa bấm.

App tải bộ cài, so kích thước và mã sha256 với GitHub, dừng daemon, sao lưu `state.json`, cài im lặng rồi tự mở lại. Nếu đang có agent chạy, bạn chọn:

- **Update when idle (khuyên dùng):** chờ các bước đang chạy xong rồi mới cài. Trong lúc chờ, task trong hàng đợi không bắt đầu; bấm **Cancel update** thì hàng đợi chạy lại.
- **Update now:** cài ngay. Bước đang dở chạy lại từ đầu sau khi app mở lại.

**Quay về bản cũ:** thoát app bằng **Thoát và dừng daemon** ở khay, rồi chạy bộ cài của bản cũ từ trang Releases. Nếu bản cũ không đọc được dữ liệu, chép bản `state.json.before-update-…bak` mới nhất đè lên `state.json` trước khi mở app.

App chạy từ source chỉ báo có bản mới; cập nhật bằng `git pull`. Bộ cài chưa ký số: app kiểm được file đúng là file trên GitHub, nhưng không chống được trường hợp tài khoản GitHub bị chiếm.

### Phát hành bản mới

**Tự động.** Merge vào `master` có đổi file trong `packages/`, `scripts/agent-tools/` hoặc `pnpm-lock.yaml` thì workflow **Release** trên GitHub chạy typecheck, lint, test, đóng gói rồi phát hành. Chỉ đổi tài liệu thì không phát hành.

- **Phiên bản:** bản mới nhất cộng một ở số cuối. Muốn nhảy số lớn hơn (ví dụ `0.2.0`) thì sửa `version` trong `packages/app/package.json` ở pull request. Workflow không commit gì vào `master`, nên số trong file này có thể thấp hơn bản đã phát hành.
- **Nội dung thay đổi** là tiêu đề các commit từ bản trước. Repository công khai nên ai cũng đọc được; viết tiêu đề cẩn thận.
- **Chạy bằng tay:** tab **Actions** → **Release** → **Run workflow** trên `master`. Không có commit mới từ bản trước thì workflow kết thúc xanh và không phát hành.
- **Workflow đỏ:** người dùng không thấy bản mới, trừ khi log ghi rõ bản đó đã công khai. Đọc log, rồi chạy lại hoặc phát hành bằng tay như bên dưới. Nếu một thay đổi về file workflow được merge đúng lúc đang phát hành, GitHub có thể từ chối tạo bản phát hành; bấm **Run workflow** để chạy lại trên `master` mới nhất.
- **Dừng phát hành tự động:** tắt workflow **Release** trong tab Actions.
- **Rút một bản lỗi:** chuyển bản đó về nháp trên trang Releases và **giữ nguyên tag** để số đó không bị dùng lại, rồi merge bản sửa.

Hai file workflow `check.yml` và `release.yml` nằm trong `.github/workflows/`. Workflow **Check** chạy typecheck, lint và test cho mỗi pull request vào `master`.

**Bằng tay.** Ở nhánh `master` mới nhất, không có thay đổi chưa commit:

```
node scripts/release.mjs             # chỉ in kế hoạch, không đổi gì
node scripts/release.mjs --publish   # làm thật
```

Mặc định tăng số cuối của phiên bản cao hơn giữa `packages/app/package.json` và tag mới nhất trên GitHub, và lấy tiêu đề các commit từ bản trước làm nội dung thay đổi. Đổi bằng `--version x.y.z` và `--notes-file <file>`. **Đọc kỹ nội dung trước khi phát hành, vì repository công khai.** Script chạy các kiểm tra, đóng gói, commit và push phiên bản, tạo bản nháp trên GitHub, so mã sha256 của file đã tải lên rồi mới công khai. Ngay trước khi commit, script đọc lại các tag trên GitHub: nếu số phiên bản đã bị bản khác lấy hoặc không còn cao nhất thì dừng, không commit hay push gì.

### Kết nối Claude Desktop

1. `node scripts/install.mjs` đã làm bước này. Làm tay thì thêm vào `claude_desktop_config.json`. Bản Store nằm ở `%LOCALAPPDATA%\Claude-Data\claude_<id>\`; hoặc mở **Settings → Desktop app → Edit config**:
   ```json
   "agent-fleet": {
     "command": "C:/Program Files/nodejs/node.exe",
     "args": ["C:/Users/<bạn>/AppData/Local/Programs/Agent Fleet/resources/services/mcp.mjs"]
   }
   ```
   Chạy từ source thì `args` là `<repo>/packages/mcp/src/main.ts`.
2. Thoát hẳn Claude Desktop rồi mở lại. Kiểm ở **Settings → Desktop app**: `agent-fleet` phải ở trạng thái **Running**.
3. **Không cần tải skill.** Tool `get_task_writing_guide` đọc thẳng `af-write-requirement` và `af-fleet-task` từ `~/.claude/skills`.
4. Tạo một **Project** (ví dụ "Agent Fleet – giao task") và dán vào Instructions:
   ```
   Bạn giúp tôi biến yêu cầu + kiến trúc thành task cho Agent Fleet (MCP server "agent-fleet").
   1. Trước khi viết task, gọi get_task_writing_guide và làm đúng theo hướng dẫn đó.
   2. Gọi list_repositories, list_agents để biết repo và lệnh agent dev được chạy; goal chỉ dùng các lệnh đó.
   3. Chốt GOAL và cách kiểm "đã đạt"; chỗ nào mơ hồ thì hỏi tôi, không đoán.
   4. Đưa bảng nháp (tiêu đề, repo, nhánh đích, rủi ro, goal, phụ thuộc); chỉ gọi create_task khi tôi đồng ý.
   5. mvp cần số issue (#123); nhánh đích mặc định của repo trừ khi tôi nói khác.
   Khi tôi hỏi tình hình: gọi get_sweep_report trước, rồi list_tasks; báo việc cần tôi trước.
   Trả lời bằng tiếng Việt.
   ```
   Chat trong Desktop không đọc được code, nên hãy tải tài liệu kiến trúc lên **Knowledge** của Project: `AGENTS.md`, `ERD.md`, `openapi.yaml`, cấu trúc thư mục.

Claude Code dùng cùng MCP server, đăng ký ở phạm vi user:
`claude mcp add --scope user agent-fleet -- node "C:/Users/<bạn>/AppData/Local/Programs/Agent Fleet/resources/services/mcp.mjs"`

---

## Dùng hằng ngày

### Giao task

**Cách nên dùng: chat trong Project của Claude Desktop.**

> Yêu cầu: form đăng ký mvp phải báo lỗi khi email sai định dạng, trước khi gọi API.
> Repo mvp, nhánh dev, issue #123.

Claude đọc hướng dẫn, hỏi lại chỗ còn mơ hồ, rồi đưa bảng nháp. Bạn trả lời **"ok tạo"** thì task được kiểm ngay. Đạt thì vào **Queued (Ready)** và chạy khi có slot. Task bạn dặn *"chưa làm"* thì vào **On hold**; khi muốn làm, kéo thẻ sang Queued. Claude không tự kéo task On hold được.

**Plan nhiều ngày:** dán cả plan vào chat. Claude gom thành task, xếp ưu tiên và `depends_on`, rồi hỏi bạn mọi điểm còn thiếu trong một lần.

**Cách khác:**

| Cách | Khi nào dùng | Giới hạn |
|---|---|---|
| App → Tasks → **+ New task** | Một task nhỏ, bạn đã biết rõ phải làm gì | Tự viết goal; **chưa chọn được phụ thuộc** |
| Claude Code (`af-fleet-task`) | Đang làm việc trong terminal hoặc IDE | Giống Desktop |

### Một goal tốt

Goal là **bằng chứng**, không phải mô tả công việc:

- Không nên: *"Thêm validate email."*
- Nên: *"`pnpm nx test go-find-web --testPathPatterns=signup` pass, có test cho email sai định dạng, và `pnpm lint` không lỗi; cả hai chạy trong phiên này."*

Luôn có ít nhất một điều kiện "không làm hỏng cái cũ", ví dụ bộ test hiện có vẫn xanh.

### Việc của bạn mỗi ngày

1. Hỏi Claude *"fleet đang thế nào"*, hoặc mở tab **Tasks**.
2. Xử lý theo thứ tự:
   - **On hold:** kéo sang Queued những task muốn làm bây giờ. Những task chưa đến lượt thì cứ để đó.
   - **Chờ duyệt plan:** chỉ duyệt được trong app (Approve / Request changes / Reject).
   - **Needs input:** trả lời trong chat. Claude gọi `update_task` và task tự quay lại Backlog. Hoặc sửa task trong app rồi bấm **Resubmit**.
   - **Failed:** đọc lý do. Sweep đã làm lại một lần rồi mà vẫn fail thì cần bạn xem.
   - **PR đang mở:** review và **merge**. Task phụ thuộc đã chạy trên PR này sẽ merge sau nó; merge PR trước xong thì Agent Fleet tự chuyển PR sau sang nhánh đích.
3. CI của PR đỏ: bạn hoặc người phụ trách sửa. Fleet không tự sửa PR.

### Đọc một task

Task mà agent đã hết lượt thử hoặc làm nhiều vòng không tiến thêm, và PR mà các task sửa không sửa nổi (CI, conflict, lỗi review), nằm ở cột riêng **Agents stuck**. Cột này chỉ hiện khi có task, không tính vào số việc cần bạn và không báo. Muốn agent làm tiếp thì mở task, ghi thêm hướng dẫn hoặc bấm **Resume**. Task dừng vì chính yêu cầu của nó sai, vì thiếu quyền, hoặc vì còn câu hỏi thì vẫn ở **Needs you**. PR đang chờ thứ chỉ người mới có (thiếu secret, thiếu quyền) cũng ở lại **Needs you**, dù trước đó đã có task sửa làm xong. Task sửa PR đã dừng tự đóng khi có task mới hơn sửa cùng PR đó; code dở của nó vẫn nằm trong worktree.

Task đã xong mà PR còn chờ bạn thì vẫn nằm ở **Needs you**: nhóm **Waiting for setup** khi còn việc setup, nhóm **Pull request needs you** khi PR không tự đi tiếp được (repo ngoài phạm vi worker, worker tắt hoặc ở chế độ *shadow*, CI, review hay conflict đang chặn mà chưa có task sửa nào). PR mà agent còn lo thì ở **Waiting for merge**. PR đang được Agent Fleet sửa (CI hỏng, conflict hoặc bị review chặn) và task sửa đang được kiểm tra hay viết lại thì ở nhóm **Waiting for fix** của cột **Waiting**: bạn không phải làm gì và nó không được đếm vào số việc cần bạn. PR chỉ sửa file test cũ hoặc `conftest.py` (ngoài `.github/`) thì agent review xem từng file trước; file nào agent review chưa xác nhận mới hiện ở **Needs you**. Làm xong setup, bấm **Confirm setup is done** trên thẻ, hoặc kéo thẻ sang **Finished**, hoặc xác nhận ở tab **PRs**: Agent Fleet tick đúng các ô đó trên GitHub và ghi lại ai xác nhận, lúc nào. PR được merge ở lượt kiểm tra sau nếu CI, review và conflict đều ổn. Tick thẳng trên GitHub cũng được.

Task mà Task Rescue Worker không cứu tiếp (đã cứu 3 lần mà không có code để mở PR, worker để nguyên, hoặc worker lỗi 3 lần) nằm ở nhóm **Rescue gave up** của **Needs you**. Trang chi tiết ghi lý do gốc, việc cần quyết và từng lần đã cứu. Trả lời hoặc bấm **Resume** thì task chạy tiếp; sửa task thì worker xem lại từ đầu. Task còn chờ cứu hoặc chờ tự chạy lại nằm ở **Agents working**.

Mỗi thẻ trong **Needs you** chỉ có hai câu tiếng Việt, tối đa 3 dòng ở cỡ cửa sổ mặc định: chuyện gì, và sau dấu "→" là việc bạn cần làm. Rê chuột vào để xem tên của hai câu. Các việc setup trùng nhau được đếm là một, nhưng hộp thoại xác nhận vẫn liệt kê và tick đủ từng ô. Nguyên văn từng việc, từng lý do, kèm đường dẫn, nằm ở trang chi tiết.

Số việc cần bạn hiện ở đầu trang và trên biểu tượng khay. Mỗi việc mới báo một lần, chậm nhất 10 giây sau khi nó cần bạn; từ ba việc trở lên trong khoảng đó thì gộp thành một thông báo, bấm vào để mở board; nếu bộ lọc repository, tính năng hoặc thời gian đang giấu một task được báo thì các bộ lọc đó trở về "tất cả" và không tự đổi lại. Bấm vào thông báo của một task để mở đúng task đó, của một pull request không thuộc task nào để mở tab **PRs** ở đúng dòng của nó. Nút **Notifications on/off** ở đầu trang tắt hoặc bật thông báo; tắt rồi thì số việc cần bạn vẫn hiện.

Bấm vào thẻ để mở trang chi tiết. Phần đầu trang trả lời ba câu hỏi: task làm gì (**What this does**), có cần bạn không (**Needs you**, chỉ hiện khi bạn phải quyết hoặc bấm nút) và đang ở bước nào (**Progress**). Bấm vào một tiêu chí để xem cách chứng minh và bằng chứng. Mô tả đầy đủ và phần kỹ thuật được gập bên dưới.

Tóm tắt lấy từ dòng `Tóm tắt:` ở đầu mô tả. Mô tả không bắt đầu bằng dòng này thì daemon nhờ model `haiku` viết một lần rồi lưu lại, và viết lại khi mô tả đổi; task đã kết thúc chỉ được viết khi bạn mở nó. Giá trị trong các file env được che trước khi gửi. Ghi chú của thẻ trong **Needs you** cũng được gửi cho `haiku` theo cách đó, một lần cho mỗi ghi chú; chưa có câu tóm tắt, hoặc câu đó dài quá hay còn đường dẫn, thì thẻ hiện câu mẫu.

### Task không cần làm nữa

Task không cần làm nữa nằm ở nhóm **No longer needed** trong cột **Finished**, tách khỏi **Rejected** (task bạn từ chối). Trang chi tiết ghi ai đóng, lúc nào, và commit hoặc pull request liên quan. Có hai cách vào nhóm này:

- **Agent Fleet tự đóng:** task được tạo để sửa một pull request, mà pull request đó đã merge hoặc đã đóng. Task đang chờ nó **không** chạy tiếp; báo cáo sweep ghi nó đang bị chặn, và bạn sửa phần phụ thuộc của nó.
- **Bạn đánh dấu "Đã xong ở nơi khác":** chuột phải vào thẻ, hoặc bấm nút trong trang chi tiết, rồi nhập **một** commit (từ 7 ký tự, đã nằm trên nhánh mà task đưa việc vào) hoặc **một** link pull request đã merge. Qua Claude thì nói *"task này đã xong ở commit …"* (tool `mark_done_elsewhere`). Task đang chờ nó chạy tiếp. Đánh dấu được cả task đã từ chối, không đánh dấu được task đang có agent chạy hoặc còn task con chưa xong. Không hoàn tác được, nhưng ghi nhầm nơi thì sửa được: bấm **Sửa nơi đã xong** (hoặc gọi lại `mark_done_elsewhere`) với commit hay pull request khác, rồi bấm Resume ở task sau đang dừng vì nơi cũ. Thư mục làm việc của developer được giữ lại, dọn ở mục Storage.

### Giao diện sáng hoặc tối

Ở thanh đầu app, chọn **Light**, **Dark** hoặc **System** (theo Windows). Lựa chọn áp dụng ngay và được nhớ cho lần mở sau.

### Mẹo

- Nhiều nhánh việc song song thì xong nhanh hơn một chuỗi dài nối nhau, vì mỗi mắt xích phải chờ mắt xích trước xong. Việc liên quan trong cùng repository nên gom vào một task, hoặc một task cha.
- Mỗi lúc chỉ chạy 2 task. Mỗi run **không giới hạn** số lượt hay chi phí: agent chạy tới khi xong hoặc hết hạn mức Claude. Xem phần cấu hình nếu muốn đặt trần.
- Task đầu tiên trên một repo mới nên nhỏ, để xem PR có đúng chuẩn của repo không.

---

## Dữ liệu và dọn dẹp

Agent Fleet **không tự xoá gì**, trừ bản sao lưu cập nhật cũ hơn 5 bản gần nhất. Bạn tự dọn khi muốn.

| Ở đâu | Chứa gì |
|---|---|
| `%LOCALAPPDATA%\agent-fleet\state.json` | Danh sách task và run |
| `…\state.json.before-not-needed-<mã>.bak` | Bản sao nguyên vẹn của `state.json`, ghi một lần trước khi các task Agent Fleet từng tự đóng được chuyển sang "không cần làm nữa" |
| `…\state.json.before-update-<bản cũ>-to-<bản mới>-<thời điểm>.bak` | Bản sao của `state.json` trước mỗi lần cập nhật app; app giữ 5 bản gần nhất |
| `…\runs\`, `…\run-contexts\` | Log từng bước và ngữ cảnh của mỗi lượt agent |
| `…\tasks\<id>\` | `plan.md`, `review.md`, `proof.md`, `pr-body.md` của task |
| `…\sweeps\` | Báo cáo quét, **chỉ ghi khi có chuyện** |
| `…\daemon.log` | Log của daemon |
| `<repo>\.claude\worktrees\` | Bản checkout của agent. Tự xoá khi task xong; còn lại nếu task fail hoặc bị reject |
| `~\.claude\projects\` | Lịch sử phiên của Claude Code, do Claude Code tự quản lý |

**Dọn trong app:**
- **Chi tiết task → Delete task:** xoá task cùng log, plan, review, proof và worktree còn sót. PR và issue trên GitHub giữ nguyên. Bị từ chối khi task đang chạy, hoặc khi còn task chưa xong phụ thuộc vào nó.
- **Tab Agents → Storage:** xem dung lượng từng loại. Mỗi loại có nút **Clear** riêng, đều hỏi xác nhận: task đã xong/fail/reject, worktree còn sót, báo cáo quét, daemon log.

## Cấu hình

### Biến môi trường của daemon

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `AGENT_FLEET_MAX_CONCURRENT` | 2 | Số run chạy cùng lúc (1–16) |
| `AGENT_FLEET_MAX_BUDGET_USD` | không giới hạn | Trần chi phí mỗi run (bỏ trống = không giới hạn) |
| `AGENT_FLEET_MAX_TURNS` | không giới hạn | Số lượt tối đa mỗi run (bỏ trống = không giới hạn) |
| `AGENT_FLEET_MODEL` | (model của agent) | Model mặc định khi agent không chỉ định |
| `AGENT_FLEET_SWEEP_MINUTES` | 5 | Chu kỳ sweep; 0 để tắt |
| `AGENT_FLEET_STUCK_MINUTES` | 20 | Không có hoạt động bao lâu thì coi là treo |
| `AGENT_FLEET_ISSUE_POLL_MINUTES` | 5 | Chu kỳ đọc GitHub issue; 0 để tắt |
| `AGENT_FLEET_DATA_DIR` | `%LOCALAPPDATA%\agent-fleet` | Nơi lưu trạng thái, log, báo cáo |
| `AGENT_FLEET_SKILLS_DIR` | `~/.claude/skills` | Nơi cài skill mặc định và đọc skill. Đặt `AGENT_FLEET_DATA_DIR` riêng mà không đặt biến này thì daemon chỉ đọc, không cài skill |
| `AGENT_FLEET_CLAUDE` / `AGENT_FLEET_GH` | `claude` / `gh` | Đường dẫn CLI |

Đổi biến xong phải khởi động lại daemon: `pnpm daemon:stop`, rồi mở lại app.

### Đội agent, workflow, repo

Sửa trong tab **Agents** và **Workflows** của app. Nếu đội được giữ trong `team.json` thì app ghi ngược vào file, và bạn cũng sửa được file đó qua PR.

---

## Xử lý sự cố

| Hiện tượng | Nguyên nhân thường gặp | Cách xử lý |
|---|---|---|
| Bấm Update xong mà app không tự mở lại | Bộ cài bị chặn hoặc lỗi giữa chừng | Mở lại app từ Start Menu. Nếu app báo bản cập nhật chưa xong, chạy bộ cài ở đường dẫn trong thông báo. Dữ liệu trước khi cập nhật nằm ở `state.json.before-update-…bak` |
| App báo `Unknown daemon method …` | Cửa sổ app cũ còn chạy với code cũ | Đóng hết cửa sổ Agent Fleet và các tiến trình `electron.exe` của nó, rồi `pnpm dev` |
| Claude báo không kết nối được daemon | Daemon không chạy | Mở app, hoặc đăng ký autostart |
| Tool `agent-fleet` không có trong Desktop | Desktop chưa nạp lại MCP | Settings → Desktop app → restart `agent-fleet`, hoặc mở lại Desktop |
| `get_task_writing_guide` báo chưa cài | Chưa có skill `af-*` | Mở app (app tự cài skill mặc định), hoặc chạy `node scripts/install.mjs` |
| App báo bạn đã sửa một skill và có bản mới | App không ghi đè skill bạn đã sửa | Muốn lấy bản mới thì xoá thư mục của skill đó trong `~/.claude/skills`. Sau đó, với skill mặc định thì bấm **Khởi động lại daemon** trong tab Agents; với [skill tuỳ chọn](skills/README.md#tuỳ-chọn) thì chạy `node scripts/install.mjs` trong thư mục repo này, vì khởi động lại daemon không cài lại nó. Muốn giữ bản của bạn thì không cần làm gì |
| App báo không biết một skill có bị sửa hay không ("cannot tell whether … was changed") | Bản đang có không có file đánh dấu đọc được và không khớp phiên bản nào của Agent Fleet, hoặc là liên kết hay file, nên app giữ nguyên | Muốn lấy bản mới thì xoá thư mục của skill đó trong `~/.claude/skills`. Sau đó, với skill mặc định thì bấm **Khởi động lại daemon** trong tab Agents; với [skill tuỳ chọn](skills/README.md#tuỳ-chọn) thì chạy `node scripts/install.mjs` trong thư mục repo này, vì khởi động lại daemon không cài lại nó. Muốn giữ bản đang có thì không cần làm gì |
| App báo không cài được skill | Thư mục skill không ghi được, hoặc có file cùng tên chặn đường | Sửa quyền của thư mục trong thông báo rồi bấm **Khởi động lại daemon** trong tab Agents. Daemon vẫn chạy trong lúc đó |
| Task vào **Needs input** | Thiếu goal kiểm được, thiếu số issue, yêu cầu mơ hồ | Đọc lý do, bổ sung, Resubmit |
| Goal "not met" | Goal dùng lệnh agent không được chạy, hoặc goal không đạt được | Viết lại goal bằng lệnh trong bảng ở trên |
| Task nằm mãi ở On hold | Được tạo kèm "chưa làm" | Kéo thẻ sang Queued, hoặc chọn task → **Start** |
| Tạo task bị từ chối vì "depends on tasks that are On hold" | Task phụ thuộc vào task đang hoãn | Tạo nó kèm "chưa làm", hoặc cho task kia chạy trước |
| Kéo thẻ mà bị hỏi thêm task khác | Task đó phụ thuộc task còn On hold, hoặc có task đang chờ nó | Đồng ý để chuyển cả nhóm, hoặc Huỷ |
| Task đứng yên ở Backlog | Đang chờ task trước xong hoặc merge (thẻ ghi rõ loại nào), hoặc hết slot | Xem báo cáo sweep (task bị chặn), merge PR đang chờ |

---

## Phát triển

```
pnpm typecheck   # kiểm kiểu toàn bộ package
pnpm lint        # oxlint
pnpm test        # vitest
pnpm e2e         # build app + chạy e2e giao diện với agent thật
```

Các bài kiểm từ đầu đến cuối nằm trong `scripts/e2e/`, ví dụ `landing-check.mjs`, `sweep-check.ts`, `issue-link-rule-check.mjs`. Đổi `scripts/release.mjs` hoặc workflow phát hành thì chạy `node scripts/e2e/release-workflow-check.mjs`: nó chạy các lệnh phát hành trong một bản sao tạm, không gọi GitHub. Nhật ký từng thay đổi kèm bằng chứng kiểm nằm trong `docs/worklogs/`.
