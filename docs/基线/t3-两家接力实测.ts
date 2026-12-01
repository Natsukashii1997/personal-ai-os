// Personal AI OS 实测：两家 AI 接力 + 停下问人。无触发器，不会自己跑。
const { workflow, agent, ask, stop, title } = T3;

const Out = Schema.Struct({ summary: Schema.String, ok: Schema.Boolean });

export default workflow(
  "paios-spike",
  { version: 1, payload: Schema.Struct({ project: Schema.String, a: Schema.String, am: Schema.String, b: Schema.String, bm: Schema.String }) },
  Effect.fn(function* (p) {
    yield* title("PAIOS 实测 两家接力");
    const impl = yield* agent.try("impl", {
      project: p.project,
      brief: "在仓库根目录新建文件 docs/paios-spike.md，内容只有一行：实现方已写入。不要提交，不要改别的文件。完成后交回 summary（一句中文说明你做了什么）和 ok=true。",
      returns: Out,
      model: { instanceId: p.a, model: p.am },
      runtimeMode: "full-access",
      timeout: "8 minutes",
    });
    if (impl.outcome === "failed") return yield* stop(`实现失败：${impl.reason}`);
    const review = yield* agent.try("review", {
      project: p.project,
      brief: `你是独立审查方，只读，不要改任何文件。请读 docs/paios-spike.md，判断它是否只有一行且内容是「实现方已写入」。实现方自述：${impl.value.summary}。交回 summary（一句中文结论）和 ok（符合为 true）。`,
      returns: Out,
      model: { instanceId: p.b, model: p.bm },
      runtimeMode: "full-access",
      timeout: "8 minutes",
    });
    if (review.outcome === "failed") return yield* stop(`审查失败：${review.reason}`);
    const answer = yield* ask("go", { title: `审查结论：${review.value.summary}。继续吗？`, choices: ["继续", "停"], timeout: "30 minutes" });
    return { impl: impl.value, review: review.value, answer: Option.isNone(answer) ? "超时" : answer.value.choice };
  }),
);
