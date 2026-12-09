# DSH 基础依赖安装：独立 pnpm 补充验证

日期：2026-12-05。源码基线：main 1cc2b6714a。与同目录 npm spike 对照。仅隔离实验，不修改生产实现、现状 DESIGN 或 Proposal。

## 环境和结果

macOS arm64，Bun 1.4.4，现有产品托管 Node 24.21.0。通过 npm pack 获取 pnpm 11.24.0 与 10.28.2 发行包，再以绝对路径 Node 执行 pnpm.cjs（无 Corepack 依赖，PATH=/usr/bin:/bin）。11.24.0 tarball 4.8 MiB，解包 20 MiB。使用隔离临时目录、缓存、store、Home；基础依赖安装禁用生命周期脚本，与现有安装器一致。

- 11.24.0 沿用用户环境的冷安装持续约 81 秒无解析输出后终止；改用独立 HOME/XDG 缓存与配置后安装成功。两次参数亦有差别，未定位具体导致等待的配置，不归因于 Corepack 或 pnpm 版本本身。
- 10.28.2 冷安装成功（42.1s，598 个安装项）；报告了 OpenTelemetry 等 peer 约束不匹配警告。11.24.0 冷安装成功（32s，598 项，node_modules 833 MiB，store 818 MiB）；首轮关闭 minimum-release-age 仅用于诊断。独立配置保留默认供应链策略的额外安装亦成功（10.5s，复用 579、下载 31、安装 607，非冷安装）；两次解析结果不完全一致，不将不同包管理器的体积差全部归因于去重。
- 11.24.0 首份安装实际检查 598 份不同 package.json，0 份 os/cpu 不适用。官方 dsh --version、web --dump-default-config（1288 行）通过。
- 两种版本的真实安装均通过 Ellamaka Bun Bridge 六模块解析、Tools profile 启动/工具注册检查及 Web profile 启动（不含 PTC）；11.24.0 默认供应链策略安装结果也通过两种 profile 启动。
- 11.24.0 重复 install --offline --frozen-lockfile 216ms，无重装，DSH 文件 inode/mtime 不变。
- 第二目录使用同一 store、复制本地锁、offline frozen install：3.3s、598 项全部复用、0 下载。pnpm 日志确认 APFS clone；同卷 df 可用空间下降约 25.4 MiB（含同期写入，非精确独占空间测量）；第二目录 du 仍为 833 MiB，不能将 du 相加当作实际磁盘占用。跨平台文件系统不保证同样效果。
- 第二目录通过 pnpm overrides 将 node-addon-require-builtin 从 0.1.10 改为 0.1.9：7.2s、复用 597、下载 3、重新布置 45 个 peer 关联安装路径；第一目录仍为 0.1.10。依赖布局变化可能重建 DSH 文件路径，不能承诺 inode 一直不变。
- 真正不同 DSH 版本 0.2.2-rc.5 使用同一 store 安装成功：12.1s，复用 273、下载 328、安装 598，--version 正确。仅作存储与安装隔离验证，不代表 Ellamaka 已适配 rc.5。
- 故意移走第二目录必需间接包 dsh-hmr：默认 install、--force 及 pnpm list 退出码均未报告错误，list 输出的包路径不存在。将损坏 node_modules 移开再 offline frozen install 成功恢复，3.7s、598 全复用、0 下载。必须保留独立实际安装完整性校验，不能仅依赖 pnpm 退出码或清单状态；按本地锁和实际图/平台校验，损坏时在排他保护下重建后再启用。
- 独立编译 Bun probe 调用托管 Node/pnpm：234ms、退出 0，PATH 不含系统 Node/pnpm。
- 官方 runPluginCommand(context,args,options) 提供 command/args/env 公开接口。实际指定托管 Node 与 pnpm.cjs，从本地 file: 源安装隔离测试插件，共享 store，PATH 不含系统 pnpm：318ms、退出 0、目标 profile 中插件存在。官方仍拥有安装/锁，不需替换插件管理器；实际产品接线及各入口验收未完成。
- 共享 Home 插件解析冲突：使用真实 rc.3、rc.5 的 createRuntimeResolution 及产品 projectRuntimePackages，先投影 rc.3 再投影 rc.5；公共 profiles/node_modules/@deepseek-ai/dsh-hmr 从 rc.3 变为 rc.5，新建插件解析进程两次分别解析到上述版本。证明独立安装与共享 store 本身不能解决不同运行版本共享 Home 的问题，不是实际两完整 App 并发验收。

## 设计建议和未决边界

优先选择产品托管的独立 pnpm（验证使用 11.24.0，不代表永久钉定该版本），基础依赖与官方插件安装使用同一受控工具和 store。保留官方依赖范围语义、精确 DSH 根版本及必要兼容约束，本地锁保持已安装依赖稳定，不把 Home 代际或普通 App 版本作为安装目录身份；一个完整 DSH 版本一份安装目录，必要时在无人使用时增量更新。App 启动不主动重新解析健康安装。完整性检查、失败保护、缓存/闲置目录回收需要明确验收，不能仅凭标准安装器推断。不同安装版本的 DSH 并行冲突应明确拒绝，独立于 Home 数据兼容性。现有旧二进制不认识新的并发规则，不能声称新规则天然保护新旧混跑；若要求强制防护而非明确迁移限制，需选择现有排他锁造成的单运行限制或另外验证兼容协议。不得因安装变化自行提升 Home 代际。

未验证：真实打包 CLI/Desktop、Electron、非 macOS 平台及非 APFS 的存储效果、完整 PTC（上一轮受嵌套沙箱限制）、生产环境离线失败/中断、并发协调与旧版本迁移、缓存回收。测试期间的依赖文件与 Home 全部隔离，结束后清理。
