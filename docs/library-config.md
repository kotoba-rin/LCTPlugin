# 维护 Obsidian 翻译项目目录

维护者在 [wordpress/lctp-catalog.json](../wordpress/lctp-catalog.json) 中设置项目标签、卷名、篇名、分组、同步地址和参读关系。已经支持这个配置的插件刷新目录即可使用改动。新增正文或附件时，还要把文件发布到对应的[文库快照](content-snapshot-protocol.md)中。

## 修改与校验

1. 保留现有的 `schema_version: 1`、`projects` 和 `relations`，在相应数组中修改条目。配置是公开的 UTF-8 JSON，大小上限为 4 MiB。不要放入用户数据、令牌或私有地址。
2. 在插件仓库根目录使用 Node.js 20 或更高版本，首次使用先运行 `npm ci` 安装仓库依赖。运行以下两条命令，先检查配置，再与各项目已发布的文件清单核对。

   ```sh
   node scripts/check-library-config.mjs
   node scripts/check-library-config.mjs --online
   ```

3. 备份站点原文件。在 WordPress 的 `wp-content/mu-plugins/` 下，与 `lctp-library-sync.php` 同目录，先写入临时文件，再原子替换 `lctp-catalog.json`。单独更新配置无需重新部署 PHP。用下面的命令核对[线上配置](https://kotoba-rin.com/wp-json/lctp/v1/catalog)与本地内容。

   ```sh
   node scripts/check-library-config.mjs --published --online
   ```

4. 在 Obsidian 文本清单点击「更新目录」，或从插件设置的「项目与同步」点击「更新清单」。确认项目标签、卷名和篇名，再从参读链接检查正反两个方向。若配置拉取或解析失败，插件提示错误并沿用上次可用配置。首次使用时可回退到内置的拉康和弗洛伊德文库。

校验命令默认读取仓库中的配置，也可以在末尾指定候选文件路径，或用 `-` 从标准输入读取。校验过程不写入文件、不读取 Obsidian 库或登录凭据。遇到错误时命令以非零状态退出。

| 参数 | 检查内容 |
| --- | --- |
| 无参数 | 离线调用插件的配置解析器，检查项目、目录层级、路径、同源地址和关联格式。 |
| `--online` | 用候选配置中的地址读取每个项目的公开版本和清单，验证清单哈希及路径，检查声明的卷、指定篇目和参读两端是否有原译文配对。启用自动互引时下载并验证索引。对手工新增或改写的段落关联，按需读取两端译文并核实唯一段号。不会下载整包，也不会逐段核实自动索引里的全部引文。 |
| `--published` | 比较线上和本地 JSON 内容，忽略缩进和对象字段顺序，保留数组顺序。发布前可只用 `--online` 检查候选改动。 |

## 新增或修改篇目

`projects` 的排列顺序决定项目标签顺序。`id` 是同步记录使用的稳定编号，`label` 是显示名。保留 `lacan` 的 `seminar` 格式和 `freud` 的 `gw` 格式。两者按发布清单自动识别课次和篇目，只需列出想改名或分组的篇目。

例如，在拉康项目已有的第十四卷对象上增加 `texts`。同一卷只保留一个对象。

```json
{
  "slug": "s14-la-logique-du-fantasme",
  "title": "La logique du fantasme",
  "texts": [
    { "file": "Leçon-15.md", "title": "第十五课", "group": "春季课程" }
  ]
}
```

- `slug` 是真实卷目录名，在所有项目中须唯一，大小写不同也算重复。`title` 只影响显示。保留原目录名和文件名的大小写、重音与 Unicode NFC 拼写。
- `file` 只写同一卷中原文、译文共用的 Markdown 文件名。每篇填写 `title`，可选 `group`。同名分组自动归在一起。省略分组时显示为“卷 → 篇”，最多支持“卷 → 分组 → 篇”。不要在分组里写路径或继续嵌套。
- 实际保存路径为 `texts/<slug>/original/<file>` 和 `texts/<slug>/translation/<file>`。项目名和分组名都不占用磁盘目录。弗洛伊德的补遗和编者附录也使用映射后的卷内路径。仅改显示名或分组时无需搬移文件。

## 加入其他翻译项目

把类似下面的对象加入 `projects`。示例中的书信项目和发布地址仅用于说明格式，使用前需要先提供相应的公开版本接口。

```json
{
  "id": "letters",
  "label": "书信",
  "format": "paired",
  "language": "de",
  "endpoint": "https://kotoba-rin.com/letters-library/latest.json",
  "volumes": [
    {
      "slug": "letters-1895",
      "title": "1895 年书信",
      "texts": [
        { "file": "Briefe.md", "title": "书信一", "group": "上篇" }
      ]
    }
  ]
}
```

其他项目采用 `paired`，按卷显式列出篇目。项目编号以小写英文字母开头，后续可用小写英文字母、数字和连字符，总长最多 40 个字符。语种填 `fr` 或 `de`。卷名避开研讨班的 `s14-` 一类前缀和弗洛伊德的 `01_GW-` 一类前缀。

版本接口按[快照协议](content-snapshot-protocol.md#最新版本接口)提供 `schema_version`、`version`、`manifest_url`、`manifest_sha256` 和 `file_count`。文件清单顶层的 `collection` 必须等于项目编号，例如 `letters`。每篇在清单内需要同一卷的原文和译文，示例所需路径为 `texts/letters-1895/original/Briefe.md` 和 `texts/letters-1895/translation/Briefe.md`。插件跳过未发布的配对，`--online` 会指出这些缺项。

## 指定项目术语表

项目对象可添加 `glossaryPath` 字段，值为项目发布清单内的单个 CSV 路径，例如 `"glossaryPath": "术语表/书信术语表.csv"`。文件必须直接放在 `术语表/` 下，不能与其他项目共用。新项目省略该字段时，术语表视图提示尚未发布。已有项目省略该字段时沿用下列默认文件。

- 拉康研讨班使用 `术语表/研讨班与拉康选集完整术语表.csv`。
- 弗洛伊德全集使用 `术语表/弗洛伊德全集术语表.csv`。

使用 UTF-8 CSV，表头为 `词目,项目译名,法语对照及原文异形,德语,英语,其他语言及符号,辞典译名,用法说明`。字段中有换行、逗号或双引号时按 CSV 规则转义。插件只按指定路径取表，忽略同名 Markdown、HTML 和分卷表。分卷初始化仍使用各卷的 `glossary.md`。运行 `node scripts/check-library-config.mjs --online` 可核对每个指定文件的清单、校验值、表头与词目数量。

## 维护三种关联

以下是 `relations` 的示例。已经存在的条目直接编辑即可。

```json
[
  { "type": "index", "project": "freud", "path": "references/lacan.json" },
  {
    "type": "text",
    "source": "texts/s14-la-logique-du-fantasme/translation/Leçon-15.md",
    "target": "texts/01_GW-I_1892-1899/translation/02-Charcot-1893.md",
    "label": "夏尔科对理论和事实的回答"
  },
  {
    "type": "segment",
    "source": "s14-15-0157",
    "target": "freud-01-02-0004",
    "label": "夏尔科对理论和事实的回答"
  }
]
```

- **自动互引**用 `index` 启用弗洛伊德文库中的 `references/lacan.json`，只写一次。删除这一项可停用自动索引。需要立即下载或更新索引时，点击文本清单的「更新互引索引」。
- **整篇参读**用 `text`，两端都写已声明卷下的中译路径，插件自动生成双向链接。不要反向再填一次。移除参读时删除这一项。
- **段落参读**用 `segment`，从拉康段号指向弗洛伊德段号，`label` 为显示的参读主题。相同段号组合可覆盖自动索引中的主题。若要隐藏索引中已有的关联，保留两端段号和标签，并加上 `"remove": true`。删除这条覆盖后，自动索引中的原关联会重新生效。配置覆盖只改变插件显示，正文里手写的链接仍保留。

## 更换同步地址

先发布新地址，再修改对应项目的 `endpoint` 并按前述步骤核验。版本、清单和下载文件均须与配置接口同源，使用 HTTPS。拉康使用 [lacanseminar](https://kotoba-rin.com/wp-json/lctp/v1/lacanseminar)，弗洛伊德使用 [freud](https://kotoba-rin.com/wp-json/lctp/v1/freud)。新配置拒绝使用拉康旧的 `/project` 地址。

插件会迁移旧的拉康官方地址，随项目配置更新默认地址，并保留读者自行设置的其他地址。当前标签使用自定义地址时，刷新会跳过公开配置。要重新跟随官方配置，可清空该项目的同步地址以恢复默认值，再点击「更新清单」。
