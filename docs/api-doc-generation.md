# API 文档生成

`docs/api-reference.md` 是路由及访问级别的规范源。执行 `npm run api:docs` 可确定性生成 OpenAPI 3.1 文件 `docs/api-openapi.json` 与简要索引 `docs/api-generated.md`；`npm run api:docs:check` 在输出过期、缺失或手工修改时失败。生成测试会与实际路由文档契约一起运行。

生成器只读取规范表中的 method/path/access/summary，并由现有集中权限分类校验 access class。它记录面板 Cookie 鉴权、`/api/v1/*` 别名和一般响应注意事项，不从处理器源码猜 request/response schema，不宣称统一的 JSON envelope。某些路由返回附件、导出或订阅原文，具体参数和错误行为应查看源契约文档及路由测试。

新增或改变路由时，先更新实际 handler 和 `docs/api-reference.md` 的表格，再运行生成命令并把两个生成文件随代码提交。验证阶段可运行 `npm run api:docs:check`。
