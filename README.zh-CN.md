[English](README.md) | 简体中文

<h2 align="center">面向复杂 B2B 场景的电商平台</h2>

<p align="center">
  <a href="https://vendure.io">官网</a> ·
  <a href="https://docs.vendure.io">文档</a> ·
  <a href="https://vendure.io/pricing">定价</a> ·
  <a href="https://vendure.io/blog">博客</a> ·
  <a href="https://vendure.io/discord">Discord</a>
</p>

<p align="center">
  <a href="https://docs.vendure.io/guides/getting-started/installation/">
    <img src="https://raw.githubusercontent.com/vendurehq/.github/main/profile/vendure-banner.png" width="1280" alt="Vendure：面向复杂 B2B 场景的电商平台，基于 GraphQL、NestJS 和 React 构建" />
  </a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@vendure/core"><img src="https://img.shields.io/npm/v/@vendure/core?label=npm" alt="npm 上的 @vendure/core" /></a>
  <a href="./LICENSE.md"><img src="https://img.shields.io/badge/license-GPLv3-blue.svg" alt="Vendure 采用 GPLv3 许可证发布" /></a>
  <a href="https://github.com/vendurehq/vendure/stargazers"><img src="https://img.shields.io/github/stars/vendurehq/vendure" alt="GitHub 星标数" /></a>
  <a href="https://github.com/vendurehq/vendure/pulse"><img src="https://img.shields.io/github/commit-activity/m/vendurehq/vendure" alt="每月提交数" /></a>
  <a href="https://vendure.io/discord"><img src="https://img.shields.io/badge/join-our%20discord-7289DA.svg" alt="加入我们的 Discord" /></a>
  <a href="./CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat" alt="欢迎提交 PR" /></a>
</p>

<br />

# 为什么选择 Vendure

Vendure 是一个工程团队可以深入核心进行改造的电商后端。按照你自己的业务方式来建模商品目录、订单、定价、促销和客户，并通过一个 GraphQL API 同时支撑 B2B、D2C、平台型市场和全渠道销售。

- **按你的业务建模，无需 fork**：通过稳定的插件契约和服务覆盖，扩展或替换系统中的任何部分。你可以新增自定义实体、定价逻辑和工作流，在不给核心打补丁的情况下改变其行为。
- **一个后端，覆盖所有渠道**：一个可扩展的核心通过 GraphQL API 服务任意前端，覆盖 D2C、B2B、平台型市场和全渠道，无需把多个独立的电商服务拼凑在一起。
- **统一的 TypeScript 技术栈**：Node.js、NestJS 和 GraphQL，全栈强类型，没有专有查询语言。可内省的 GraphQL Schema 让 LLM 工具调用、MCP 服务器和智能体框架的接入变得直接明了。
- **开箱即用的电商基础模块**：商品目录、订单、客户、促销、渠道、税费、配送、支付和库存都已内置。同一套扩展模型还能让你在此之上构建贴合自身业务的工作流。
- **已在生产环境中验证**：已被企业团队用于生产环境，并经受住了高交易量的考验。稳定的插件契约提供安全的扩展点，无需 fork。

<a href="https://vendure.io/core">了解我们为何这样构建 Vendure</a> · <a href="https://vendure.io/compare">看看 Vendure 与其他方案的对比</a> · <a href="https://vendure.io/migrate">从其他平台迁移过来</a>

<br />

# 安装

### 快速开始

脚手架生成一个项目，服务端、Worker、管理后台和 GraphQL API 都已就绪，可直接运行：

```bash
npx @vendure/create my-shop
```

需要 Node.js 22.12+（20.19+ 仍可运行，但 Node.js 20 已停止维护）和一个 SQL 数据库（PostgreSQL、MySQL、MariaDB 或 SQLite）。[入门指南](https://docs.vendure.io/guides/getting-started/installation/)涵盖了配置、种子数据和你的第一个插件。如有问题，欢迎到[我们的 Discord](https://vendure.io/discord)提问。

### 自行托管

Vendure 可以运行在任何能运行 Node.js 的地方，包括 Docker、Kubernetes、单台虚拟机或任意云服务商。自行托管免费，数据始终留在你自己的数据库里。详见[部署指南](https://docs.vendure.io/guides/deployment/)。

### Vendure Cloud

[Vendure Cloud](https://vendure.io/cloud) 是 Vendure 的托管运行时。推送代码到 Git 即可部署，每个 Pull Request 都会生成一个预览环境，数据库、队列、搜索、备份和扩缩容都由它统一管理。它运行的正是你可自行托管的同一套应用，因此迁移到 Cloud 无需重建。所有付费方案都免费包含 Cloud。目前 Cloud 处于设计合作伙伴预览阶段，计划于 2027 年第一季度正式发布。

<br />

# Core 包含的功能

通过插件，你可以扩展或替换以下任意功能。

| 功能 | 涵盖内容 |
|---|---|
| **[商品目录](https://docs.vendure.io/guides/core-concepts/products/)** | 商品、变体、分面、集合，以及任意实体上的[自定义字段](https://docs.vendure.io/guides/developer-guide/custom-fields/) |
| **[订单](https://docs.vendure.io/guides/core-concepts/orders/)** | 购物车、订单草稿、订单修改、履约和退货 |
| **[库存](https://docs.vendure.io/guides/core-concepts/stock-control/)** | 多地点库存、库存分配和缺货预订 |
| **[促销](https://docs.vendure.io/guides/core-concepts/promotions/)** | 可自由组合的条件与动作，也可以自己编写 |
| **[支付](https://docs.vendure.io/guides/core-concepts/payment/)** | 与服务商无关的支付和配送集成 |
| **[渠道](https://docs.vendure.io/guides/core-concepts/channels/)** | 单个实例支持多渠道、多地区、多币种和多语言 |
| **[插件](https://docs.vendure.io/guides/developer-guide/plugins/)** | 无需 fork 核心，即可扩展或覆盖任意服务、实体或策略 |
| **[GraphQL API](https://docs.vendure.io/guides/developer-guide/extending-the-graphql-api/)** | 带类型的 Shop 与 Admin API，均可扩展。智能体框架和 MCP 服务器可通过内省读取 Schema |
| **[管理后台](https://docs.vendure.io/guides/extending-the-dashboard/getting-started/)** | 基于 React 和 TanStack 的管理应用，可用你自己的页面和表单元素进行扩展 |
| **[TypeScript API](https://docs.vendure.io/reference/typescript-api/)** | 每个服务、策略和事件都有带类型的参考文档 |

<br />

# 开源核心之外

Vendure 在本仓库之上提供了四个付费方案：Starter、Growth、Scale 和 Enterprise。它们增加了企业账户、报价、合同定价、账户层级、审批、单点登录和审计日志等 B2B 功能。所有付费方案还都包含 Vendure 团队的直接支持、商业许可证，并免费包含 Vendure Cloud。详见[方案与定价](https://vendure.io/pricing)。

# 本仓库包含什么

这是 Vendure 的源码 monorepo，包含 `@vendure/core` 框架、基于 React 和 TanStack 的管理后台、CLI、官方插件，以及一套端到端测试工具。如果你想用 Vendure 开发，请运行 `npx @vendure/create`（见[入门](#安装)），不要直接克隆；只有想为 Vendure 本身做贡献时才需要克隆本仓库。

# 参与贡献

欢迎各种形式的贡献：修 Bug、加功能，或完善文档。我们的**[贡献指南](./CONTRIBUTING.md)**涵盖了从搭建开发环境到提交第一个 Pull Request 的全部内容。

可以认领一个[带标签的 Issue](https://github.com/vendurehq/vendure/issues?q=is%3Aissue%20state%3Aopen%20label%3A%22%F0%9F%91%8B%20contributions%20welcome%22)，作为你的第一次贡献。

# 安全

如需报告疑似安全漏洞，请使用
[GitHub 的私密漏洞报告功能](https://github.com/vendurehq/vendure/security/advisories/new)。
请不要通过公开的 GitHub Issue 或电子邮件披露安全漏洞。详情见我们的
[安全政策](./SECURITY.md)。

# 版本发布

补丁版本会定期发布。关注我们的[发布说明](https://github.com/vendurehq/vendure/releases)，及时了解最新动态。

# 许可证

Vendure 是采用 [GPLv3 许可证](./LICENSE.md)的开源项目。基于 GraphQL API 开发，并不会让你的店面或服务受 GPLv3 约束；[插件许可证例外](./license/plugin-exception.txt)还允许你以任意自选许可证发布自己的 Vendure 插件（见[许可证常见问题](./license/license-faq.md)）。所有付费方案都包含商业许可证。详见[定价](https://vendure.io/pricing)。

# 专业服务

需要帮助把项目推进到生产环境吗？我们的团队提供[专业服务](https://vendure.io/services)：由构建 Vendure 的人亲自为你做架构评审、实施支持和上线就绪评估。
