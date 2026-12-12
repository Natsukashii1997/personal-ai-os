// 在真实 T3 上验证假 T3 模拟不了的三件事（issue #86）：事务全成全不成、两个运行同时认领不重复、崩溃重启后已做完的步骤不重做。
// 只读写 probe/<label>/ 开头的键，不碰 paios/ 的真实队列和开关，不开 PR、不发消息。由 verify/t3-probe/run.mjs 临时软链进
// ~/.t3/workflows/、跑完删掉。认领那段按 workflows/paios.ts 夜班取活事务的读、判断、写的先后另写一份（停班键 → 上限 → 已被认领 →
// 写认领、计数、记下取了哪件；认领值写 run.id、记录写 pick/ 而不是夜班的 lane 和 memo），测的是 T3 引擎的事务和并发语义。
// 先后由 tests/t3-probe.test.mjs 和夜班对齐，夜班改了认领顺序那条测试会红。
const { workflow, step, store, sleep, title } = T3;

const Payload = Schema.Struct({
  label: Schema.String,
  mode: Schema.String, // claim | claim-bare | counter | abort | abort-bare | crash
  n: Schema.Number, // claim：候选几件；counter：加几次
  max: Schema.Number, // claim：一共最多认领几件（照夜班的上限）
  nap: Schema.Number, // crash：中间那段可跨重启的等待，秒
  slow: Schema.Number, // crash：慢步骤里干等几秒（在这段时间里杀掉 T3）
  gap: Schema.Number, // claim、counter：事务里读完、写之前停几毫秒，把两个运行撞车的窗口拉大
  party: Schema.Number, // claim、counter：几个运行先集合再一起开始（T3 开跑一个运行时快时慢，不集合就不一定交错）
});

export default workflow(
  "paios-probe",
  { version: 1, payload: Payload },
  Effect.fn(function* (p, run) {
    yield* title(`探针 ${p.mode} ${p.label}`);
    const base = `probe/${p.label}`;
    const count = store.entry(`${base}/count`, Schema.Number);
    const halt = store.entry(`${base}/halt`, Schema.String);
    const log = store.entry(`${base}/log`, Schema.Array(Schema.String));
    // 对外动作的替身：往日志里追加一行（原子追加），事后数每行出现了几次
    const note = (line: string) => log.update((cur: any) => [...Option.getOrElse(cur, () => [] as string[]), line]);
    if (p.party > 1) {
      const arrived = store.entry(`${base}/arrived`, Schema.Number);
      yield* step("arrive", { returns: Schema.Number }, arrived.update((n: any) => Option.getOrElse(n, () => 0) + 1).pipe(Effect.map((o: any) => Option.getOrElse(o, () => 0))));
      yield* step("gather", { returns: Schema.Number }, Effect.gen(function* () {
        for (let i = 0; i < 600; i += 1) {
          const n = Option.getOrElse(yield* arrived.get, () => 0);
          if (n >= p.party) return n;
          yield* Effect.sleep(Duration.millis(50));
        }
        return yield* Effect.fail("30 秒内没凑齐");
      }));
    }

    if (p.mode === "claim" || p.mode === "claim-bare") {
      // claim-bare 是对照：同样的读写不包事务，应该抢出重复认领（证明 claim 没撞车是事务起的作用）
      const tx = (e: any) => (p.mode === "claim" ? store.transaction(e) : e);
      const got: string[] = [];
      for (let i = 0; i < p.n; i += 1) {
        const id = `item-${i}`;
        const res = yield* step(`claim-${i}`, { returns: Schema.String }, tx(Effect.gen(function* () {
          const hh = yield* halt.get;
          if (Option.isSome(hh)) return `halt:${hh.value}`;
          if (Option.getOrElse(yield* count.get, () => 0) >= p.max) return "full";
          const c = store.entry(`${base}/claimed/${id}`, Schema.String);
          if (Option.isSome(yield* c.get)) return "taken";
          if (p.gap) yield* Effect.sleep(Duration.millis(p.gap));
          yield* c.set(run.id);
          yield* count.update((n: any) => Option.getOrElse(n, () => 0) + 1);
          yield* store.entry(`${base}/pick/${run.id}/${i}`, Schema.String).set(id);
          return "ok";
        })));
        if (res === "ok") got.push(id);
      }
      return { mode: p.mode, run: run.id, got };
    }

    if (p.mode === "counter") {
      for (let i = 0; i < p.n; i += 1) {
        yield* step(`inc-${i}`, { returns: Schema.Number }, store.transaction(Effect.gen(function* () {
          const n = Option.getOrElse(yield* count.get, () => 0) + 1;
          if (p.gap) yield* Effect.sleep(Duration.millis(p.gap));
          yield* count.set(n);
          return n;
        })));
      }
      return { mode: p.mode, run: run.id, got: [] };
    }

    if (p.mode === "abort") {
      // 事务里先写认领和计数，再故意失败：真 T3 应该一条都不留
      const r = yield* step.try("abort", { returns: Schema.String }, store.transaction(Effect.gen(function* () {
        yield* store.entry(`${base}/claimed/item-x`, Schema.String).set(run.id);
        yield* count.update((n: any) => Option.getOrElse(n, () => 0) + 1);
        return yield* Effect.fail("故意在写了两样之后失败");
      })));
      return { mode: p.mode, run: run.id, got: [String(r._tag ?? "")] };
    }

    if (p.mode === "abort-bare") {
      // 对照：同样两笔写入、不包事务，然后失败：应该留下半截（证明上面「一条不留」是事务起的作用）
      const r = yield* step.try("abort", { returns: Schema.String }, Effect.gen(function* () {
        yield* store.entry(`${base}/claimed/item-x`, Schema.String).set(run.id);
        yield* count.update((n: any) => Option.getOrElse(n, () => 0) + 1);
        return yield* Effect.fail("故意在写了两样之后失败");
      }));
      return { mode: p.mode, run: run.id, got: [String(r._tag ?? "")] };
    }

    // crash：做完的一步、可跨重启的等待、执行中途会被杀掉的慢步骤、最后一步
    yield* step("side-1", { returns: Schema.Null }, Effect.gen(function* () { yield* note(`side-1 ${run.id}`); return null; }));
    yield* sleep("nap", Duration.seconds(p.nap));
    yield* step("slow", { returns: Schema.Null }, Effect.gen(function* () {
      yield* note(`slow-start ${run.id}`);
      yield* Effect.sleep(Duration.seconds(p.slow));
      yield* note(`slow-end ${run.id}`);
      return null;
    }));
    yield* step("side-2", { returns: Schema.Null }, Effect.gen(function* () { yield* note(`side-2 ${run.id}`); return null; }));
    return { mode: p.mode, run: run.id, got: [] };
  }),
);
