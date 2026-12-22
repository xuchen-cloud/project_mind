# DSH Office 工作副本

[实施计划与验收](../../docs/requirements/dsh-office-delivery.md) · [首包 #336](https://github.com/xuchen-cloud/project_mind/issues/336)

本包独立安装。默认 Mind 构建不加载这些工具，也不增加 Python 或 LibreOffice 运行时。当前支持用真实 DSH 会话处理**可信的简单 Excel 工作副本**。不适合直接处理不可信文档或接管用户原件。

## 本地复现

在仓库根目录使用 Node 24.24.0 和 Python 3.9 或更高版本。macOS 的命令如下。Python 环境放在仓库之外，子进程通过绝对路径启动。

```sh
npm --prefix packages/dsh-assistant ci --no-audit --no-fund
npm --prefix packages/dsh-office ci --ignore-scripts --no-audit --no-fund
office_env="$(mktemp -d)"
python3 -m venv "$office_env"
export DSH_OFFICE_PYTHON="$office_env/bin/python"
"$DSH_OFFICE_PYTHON" -m pip install -r packages/dsh-office/python/requirements.txt
"$DSH_OFFICE_PYTHON" -B -m unittest discover -s packages/dsh-office/python
npm --prefix packages/dsh-office test
npm --prefix packages/dsh-office run test:integration
```

若需查看样例，在运行集成测试前设置 `DSH_OFFICE_EXAMPLE_DIR` 为一个尚不存在、父目录可写的绝对路径。测试成功后会保留 created、edited 两组 XLSX、PDF 和首张 PNG。每次使用新目录。测试使用本地脚本化模型，无需真实模型密钥，不打开应用。

## 执行链

- [plugin.mjs](plugin.mjs) 的 installExcelTools 注册 dsh_excel_create 与 dsh_excel_edit。复用同一份 Harness 的工具注册、会话和写入权限。执行前和交付前核对作用域。工具只接收工作表及单元格、选区 ID 及变更。没有模型指定输出目录、Python 路径或脚本的入口。
- 受信调用方提供 python、getSelection 和 publish。getSelection 用真实会话和选区 ID 解析冻结的文件 bytes、原始 SHA-256 十六进制 hash 和 selection。selection 沿用 [渲染器](../office-xlsx/selection.ts) 的 sheetId、sheetName、coordinates、range、cells。宿主负责 sheetId 与 sheetName 的绑定。publish 接收副本 workbook、pdf、preview、发起会话和请求 ID，修改时还接收 expectedHash。调用方负责在交付时处理并发冲突。集成测试用临时文件模拟登记与结果接收，不代表生产文件提交。
- [excel.mjs](excel.mjs) 按任务新建临时目录，验证输入摘要，调用固定的 [Python 脚本](python/worker.py)。每个单元格以零基 row、column 和 kind 指定。number、string 使用 value，formula 使用以等号开头的 formula，blank 不传值。只支持内部引用、SUM 和简单算术。编辑只允许已有工作表内的单个连续矩形，每格核对原值，公式还核对缓存。重复、越界、选区遗漏和过期均拒绝。
- [libreoffice.mjs](libreoffice.mjs) 用 Kit 0.2.5 将候选复算至另一个 XLSX，再转 PDF 并取首页 PNG。Python 重开并对照表名顺序、可见性、尺寸、常量、公式和缓存。遇到异常不交付。模型只获得结果摘要，编辑时不返回未选区域的公式或值。工具始终返回 saved=false。校样需要实际阅读，生成成功不代表布局正确。

## 限制

每次工作副本作业最多 90 秒，其中 Kit 最多 60 秒，单次引擎操作最多 30 秒。JSON 请求上限 128000 字节，输入 XLSX 上限 8000000 字节，展开上限 32000000 字节。最多 16 张表、10000 个非空单元格，每表行列上限 10000 × 256，矩形覆盖不超过 100000 格。单个选区最多 256 格。包含图形、宏、外链、合并、透视、工作表保护或不支持的公式会被拒绝。不同引擎会重新序列化文件，未验证所有样式、元数据和第三方扩展的往返保真。

临时目录和精简环境变量用于隔离作业，不能替代操作系统沙箱。当前仅用合成数据测试。正式使用前还需要完成平台分发、原生授权、真实选区绑定、文档安全隔离、内容保真和文件事务验收。
