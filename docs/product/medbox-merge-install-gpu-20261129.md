# 小药箱：合并、保数据测试安装与云端转GPU

## 当前结果与身份

Jovi授权合并PR18、先备份并保留手机现有数据，再用专用空测试库安装测试；新增腾讯云失败自动转4070。生产库、家庭库存、真实账号不属于本轮测试范围。

- PR18已合并，main为f8e536e0b77fe7b261d9f67f674bba772f95c45b；合并后CI 46218393542成功。
- 本轮程序候选d1b1cd609ff47f55f27c6d87378387430bd1b904，PR19保持Draft，变更编号MEDBOX-20261129-01至05。正式版本未分配，候选1.2.5/build26。
- 工作目录E:\AI_Tools\Codex\worktrees\medbox-unified-20261128-0f3fc479\source；原App与小程序工作区及他人改动保留。
- API树16891d68bac7aa19cab17f05566b686fcf67151a，小程序树95620238e3e5904fb1b4820e26a0076978ecfc27，Flutter树2fb858bf9c2743be84f70706169daf1d80cf95fe。
- 证据根E:\AI_Tools\Codex\worktrees\medbox-unified-20261128-0f3fc479\stages\20261129-merge-install-fallback。下文JSON和日志均位于该根，不包含凭据或家庭业务内容。

## 实际验证

| 层次 | 证据与边界 |
| --- | --- |
| API定向 | 48通过，含云端主备失败转GPU、GPU空结果、人工确认、配置与时间预算；logs/focused-after-all.log。 |
| 专用空库API全量 | 574通过、0失败、0跳过；实际命令npm run test --workspace @home-medicine/api。PG17.11从空库启动，受限测试role无superuser/createdb/createrole/replication/bypassrls，tmpfs独立容器，绝不连接正式库。evidence/isolated-test-runtime.json、logs/api-full-isolated-pg.log。 |
| Flutter | analyze退出0；SDK直接调用flutter_tools.snapshot test --no-pub --reporter=json，928通过、19跳过、0失败。修复跨分钟测试波动后复跑完成，logs/flutter-full-recheck.log。后续Android清单、图标和构建号变动未改lib/test树；d1b1cd6的lib/test树与0f99294一致，不能把旧全量结果写成新SHA重跑。 |
| App真实隔离API认证 | 使用实际ApiAuthRepository、真实隔离API、内存存储完成认证与owner/family核验，退出0；logs/real-api-app-auth-v2.log。不涵盖Android原生插件，也没有打印令牌。 |
| Android正常变体 | 修复Debug明文清单覆盖冲突；普通Debug/Release清单任务和两种lint在33af8af退出0、各0错误/3警告。build26补充检查退出0，两种lint各0错误/2警告；evidence/native-iconfix-checks.json。 |
| 构建边界 | 无显式试用签名或非回环API时，隔离包配置按预期拒绝；evidence/native-checks.json。Windows构建使用显式--android-project-arg传递标记，禁止只依赖可能改变大小写的环境变量。 |
| build26 APK | 签名、非debuggable、包名com.joviluma.home_medicine_flutter.trial、1.2.5/26均实际核验。APK SHA256 bdf44585a7a59b68858b08e3f5b6b65ce40d561898d3c97ee12de36ab5ce4b2f；证书SHA256 9ab144e824abf26a5941819abb06831288c36a8bfe622657e3dc9d88281fc774。evidence/apk-build26-verified.json。 |
| 动态通知图标 | build25实际APK缺失mipmap/ic_launcher；build26添加精确保留规则后，aapt2在优化后的真实APK中确认通知图标和App图标均存在。没有关闭资源优化或吞掉身份清理错误；evidence/release-notification-resource.json。 |

### 真实4070推理与私有链路

仅使用本轮自制合成软件说明书，非药品、非病历、非家庭图片；fixture SHA256 c9221f24e9c0059a7b50d1e5bb7784ca29c727ede7adc497e1edf2fb1c3c4eab。

1. 隔离API将云端主/备设为本地合成503，再实际调用4070 SUPER上的qwen3.5:4b：8.91秒、HTTP200，两次云尝试和一次GPU尝试，识别文本非空且requiresConfirmation=true。药品、批次、照片在识别前后均为0。evidence/gpu-real-inference.json。
2. 服务器上新建独立、0700目录内0600 Unix socket，通过已验证SSH会话转发到本机Ollama；同一合成图27.38秒返回，模型qwen3.5:4b、done=true。未开放公网11434，也没有接管正式socket、重启正式API或查询正式DB。测试专属SSH进程已停止；evidence/private-gpu-channel.json。
3. 这些证明本机推理和临时私有通道可用，不证明正式通道持续运行、真实药品准确率或App照片选择流程已验收。现有常驻通道仍有OWNED_CHILD_DID_NOT_EXIT历史阻断，未自动接管。

## 腾讯AI接入的真实状态

源码包含两条独立能力：小程序cloudfunctions/aiRelay使用CloudBase文字模型；照片通过API TokenHub视觉模型。CloudBase文字接入不能代替图片识别，也不证明运行中已经选择TokenHub。

本轮只读服务器容器元数据确认：API仍为1.2.3，MEDICINE_RECOGNITION_PROVIDER实际为ollama；TOKENHUB_API_KEY存在，主视觉模型名hy-vision-2.0-instruct；GPU_FALLBACK_ENABLED未启用。没有展示密钥值、调用正式aiRelay或写正式ai_usage。证据evidence/remote-provider-current.json。腾讯文字云函数当前部署和实际成功调用不在本轮证据范围。

新补丁在显式启用后使用腾讯主模型10秒→腾讯备模型10秒→GPU30秒，只对网络/超时/429/5xx等可用性故障切换；无效图、鉴权失败、坏输出与正常空结果不会触发额外GPU识别。空结果仍显示未提取，保留手填与人工确认，任何识别响应不自动写库存。详见[回退配置](medbox-gpu-fallback-20261129.md)。默认开关关闭，正式服务器尚未部署新补丁或改provider。

## 手机备份、已安装与暂停项

- 原包com.joviluma.home_medicine_flutter的1.2.1/build20 APK已备份；完整私有目录8文件以Windows DPAPI CurrentUser密文保存，解密读回、tar完整性和规范化文件指纹一致。未把业务内容解析进日志。备份位于backups/phone-before-install，清单evidence/phone-backup.json。
- 原App为一致性快照被force-stop；没有卸载或清数据。Android Keystore留在原设备，备份读回不是跨机恢复验收。后续需要Jovi手动打开原App一次恢复正常运行和提醒，避免测试代理访问家庭库存。
- build25并排签名Release实际install-r成功，首装时间2026-11-29 11:57:12；evidence/phone-trial-installed.json。第一次启动停在恢复页，不能记为业务测试通过。build26已修复实际缺失通知资源，尚未上机复验。
- MateLink提出设备6e4fa92f独占时段后，小药箱立即暂停安装、启动、点击、截图/投屏及自动手机操作；本项目安装包装器和专属子进程已中止，共享ADB server未改。不自动夺回设备。
- 待设备明确释放后：先核安装/前台状态与原App指纹，再保数据install-r build26，复验启动、空结果/手填、显式合成保存及回读、重开/崩溃检查。当前没有手机截图或手填保存通过证据，不把API单测/推理代替手机验收。

## 合并与部署门槛

PR18主线合并完成。PR19包含新增GPU与隔离安装修复，须取得独立审查及最终精确HEAD的必过CI后再合并。Magpie指定CodeArts GLM请求超时、DeepSeek请求502，没有有效独立审查结论；未切到Codex/Astra或反复重试。

当前仅独立本机测试API/空PG已部署，临时GPU私有通道测试已结束。正式API/正式库、家庭库存、微信上传与平台发布保持原状态。云端优先和正式4070常驻通道、真实说明书材料、手机保数据复验、真实部署备份/回退与告警触达仍待后续门槛。

管理台本轮revision只读核验退出1，仍报worktree does not belong to the registered repository；指定合同路径也不存在，未发送新上报，不自动重试、不冒用原工作区或修改登记。最终CI、补充原生检查、知识库更新和停止前状态以本证据根的candidate-receipt.json为准。
