# 腾讯云识图与4070备用通道

小程序文字AI经wx.cloud.callFunction(aiRelay)调用腾讯CloudBase文字模型；图片识别经API的TokenHub混元视觉。它们是两条接入，CloudBase文字礼包不等于TokenHub视觉额度。11月18日有原链路回执，当前运行和真实请求另取新证据。

## 识图策略

GPU_FALLBACK_ENABLED=false保持原行为。开启true后：
1. 原云主模型，最多10秒。
2. 原云备用模型，最多10秒。
3. 两者发生网络故障、超时、429或5xx时，调用GPU_FALLBACK_BASE_URL的Ollama/api/chat，最多30秒。
4. GPU_FALLBACK_MODEL默认qwen3.5:4b，须与实际已安装、支持vision且GPU可用的模型一致。
5. 错误图片、鉴权/请求错误、格式异常或正常返回的空内容直接交原错误/未提取和手填流程；不将它们悄悄转成成功。
6. 已收到400/401/403/404/422等明确拒绝时，即便错误说明的响应体超时或断链，也不改成可用性故障。408、429和5xx仍保留回退资格。

备用结果附加提示、requiresConfirmation仍为true。所有请求保留既有图片/响应长度和格式校验，不自动入库；主、备都失败时保留现有草稿和手填流程。

## 部署边界

GPU_FALLBACK_BASE_URL必须明确配置为已核验的私有端点，禁止含用户密码、query或fragment。优先复用现有SSH Unix-socket专属通道及Docker内网桥，不公开11434。电脑休眠/离线或通道不可用时应返回可手填的明确失败，不能承诺设备断电仍在线。代码开关默认关闭；本轮只在专用空测试库环境启用，正式API与家庭库存不改。

Ollama端不接收云API密钥，HTTP重定向被拒绝。模型结果只是资料草稿，不推断医学结论。实际供应商调用、图片识别准确率、GPU推理、数据库与真机验收分别记录。

## 验证

新增用例覆盖云成功不碰本机、主/备失败准确切换一次、超时与50秒预算、非法配置、关闭开关、直接Ollama、空GPU结果、总故障及确认前零库存写入。客户端补GPU空说明书警告用例。实际命令、SHA、硬件/通道与手机回执在本轮外层evidence保存。

腾讯官方接入说明见 https://docs.cloudbase.net/ai/available-models 及 https://docs.cloudbase.net/ai/model/miniprogram-access 。运行aiRelay会记录ai_usage，正式云环境调用不属于本轮空库验收，需独立测试环境或只读状态核实。
