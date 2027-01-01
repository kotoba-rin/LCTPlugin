# 公开文库快照协议

文库同步使用 HTTPS 版本清单和文件 SHA-256，不依赖读者电脑上的 Git，也不区分 Reader 与 Editer。Git 仅用于维护者在发布前选择一个确定的已提交内容版本。

| 文库 | 公开 GET 路径 | 站点发布目录 | 插件内的同步目录 |
| --- | --- | --- | --- |
| 拉康研讨班 | `/wp-json/lctp/v1/lacanseminar` | `/lctp-library/` | `project-sync/` |
| 弗洛伊德全集 | `/wp-json/lctp/v1/freud` | `/fctp-library/` | `project-sync/freud/` |

两个入口由 `wordpress/lctp-library-sync.php` 注册。各文库拥有独立的版本指针、不可变发布目录、目录缓存、同步基线和恢复日志。客户端按选中的文库验证目录类型和允许的文件路径。两套阅读文件可以共存于同一 Obsidian 库，路径相同的本地差异文件受同步保护。

## 项目配置与旧接口迁移

把 `wordpress/lctp-library-sync.php` 和 [lctp-catalog.json](../wordpress/lctp-catalog.json) 一起安装到站点的 `wp-content/mu-plugins/`。每次 GET [项目配置](https://kotoba-rin.com/wp-json/lctp/v1/catalog) 都重新读取 JSON 并返回 `Cache-Control: no-store`。只填写公开资料，切勿把个人设置、令牌或私有地址写入该文件。修改后先验证 JSON，再用同目录临时文件原子替换，核对接口结果与本地配置，并在插件内刷新目录。文件缺失、超过 4 MiB、顶层格式无效或使用符号链接时，接口返回 503。

拉康旧地址 `/wp-json/lctp/v1/project` 默认提示更新。分阶段上线时按以下顺序操作。

1. 先备份原文件到站点公开目录外，在 MU 插件目录创建空文件 `lctp-project-transition.flag`，再安装新配置和 PHP。标记存在时，旧地址继续提供拉康文库，供新版公开下载前的旧客户端使用。
2. 核对拉康新旧入口的版本、ETag 和文件清单校验值。临时给旧版测试库的同步地址加上 `?upgrade=preview`，在 Obsidian 里确认升级提示。新版的空库应只通过新入口读取拉康文库。
3. 确认新版可下载后，将标记移出 MU 插件目录，直接请求旧地址复查升级提示。需要恢复旧版同步时，放回标记即可。

0.2.17 对非 200 响应只显示 HTTP 状态码。旧接口因此以 200 返回 `code: lctp_plugin_update_required` 和中文 `message`，同时指向同源的只读提示清单 `/wp-json/lctp/v1/project/update-required`。清单唯一的路径是允许目录以外的提示文字，没有可下载的文件。旧插件会在验证路径时显示“同步清单包含未授权文件”及更新说明，此时尚未替换目录缓存或写入正文。两个提示响应均禁止缓存。

## 弗洛伊德全集的 Jenkins 发布

弗洛伊德项目的 Jenkins 任务使用与网站相同的已检出提交。在网站发布验证成功后，运行已部署且校验过 SHA-256 的发布脚本。更新脚本时一并更新 Jenkins 中的校验值。发布脚本与 `build-project-snapshot.py` 放在同一受信目录，任务须串行执行。示例命令如下。

```bash
python3 scripts/publish-freud-library.py \
  --source-root /path/to/Freud-Chinese-Translation-Project \
  --output-dir /path/to/site/fctp-library \
  --revision "$SOURCE_SHA" \
  --lacan-root /path/to/Lacan-Chinese-Translation-Project \
  --lacan-revision "$LACAN_SHA" \
  --index-tools /path/to/trusted/index-tools \
  --site https://kotoba-rin.com
```

`SOURCE_SHA` 和 `LACAN_SHA` 分别是弗洛伊德与拉康源码的完整提交哈希。弗洛伊德任务从已上线拉康文库的 `source_revision` 找到 `reading` 提交，读取其中的 `.reading-source.json`，核对分支和祖先关系后取其中的 `main` 源提交。这里需要带有参读信息的源码。

两条 Jenkins 流水线都调用 `build-project-snapshot.py --collection freud --index-only`，传入以上两个项目路径、提交、受信脚本目录和独立的 `--output-dir`。脚本从 Git 对象提取材料，在临时目录中用校验过的 `check_freud_links.py`、`build_from_texts.py`、`lacan.py` 生成并检查 `scripts/freud_works.json` 和 `references/lacan.json`。Jenkins 将两个文件及包含来源、数量与校验值的 `index-report.json` 归档。验证和 mdBook 构建临时使用新索引，任务不向源码分支写回生成文件。

拉康发布成功后异步触发弗洛伊德任务，避免占用同一执行器相互等待。弗洛伊德单独发布也执行上述检查。核对上线状态时需查看两条任务的结果及 WordPress 当前清单。清单的 `source_revision` 与 `lacan_revision` 记录索引所依据的两份源码，即使仅拉康引用发生变化也可生成新的弗洛伊德快照。

发布脚本在临时目录生成 `--collection freud` 快照。固定版本就绪后，先通过 HTTPS 校验清单、整包和各类样本文件，再原子切换 `latest.json`。若 WordPress 接口返回的版本信息不符，脚本恢复先前的指针。只在本地生成快照时，使用下方构建命令，增加 `--collection freud`，改用弗洛伊德项目根目录、独立输出目录和 `/fctp-library/releases` 地址。

弗洛伊德清单在下述公共格式上增加 `collection: "freud"` 和 `freud_titles`。后者按中译文件路径记录中文篇名。正卷和补遗卷按同一卷内 `original/` 与 `translation/` 下的同名文件配对。两边都检查，任一篇缺少对应文件或同卷篇号重复就停止构建。编者序和书目说明按文件名归入对应分卷。发布前分别通过 HTTPS 抽查补遗原文和中译。

仅选取提交中的公开 GW 文章、附录、补遗原文与中译、术语表、知识卡、配图、互引索引和说明文件。补遗卷保留原件出处、待校订说明、公开影像链接和知识卡指向原文的段号链接。发布副本移除旧格式中指向本地 PDF 的逐段导航，不打包影印件。单篇同步不下载目录，因此补遗篇首的目录链接指向 GitHub 主分支的公开目录。其他说明文档中指向包外协作文档及 HTML 术语表的链接改为固定提交地址。哈希以发布副本为准。原项目工作树保持原样。

首次切换补遗双语版时，先更新插件。旧版插件会拒绝含补遗原文的清单。两条流水线使用的构建脚本都要与包含补遗双语文件的弗洛伊德提交配套更新，包括仅构建索引的任务。

同步一篇弗洛伊德文本时先处理正文和引用附件，再单独同步同一版本的 `references/lacan.json`。索引同步失败或存在本地修改时，已保存的正文仍可阅读。用户也可在任一文本清单独立更新索引。使用默认接口且尚无本地索引时，首次成功同步研讨班课文也会下载索引。手动刷新目录或开启启动检查后，插件会检查已有索引并保留本地修改。

## 从 GitHub reading 分支更新拉康研讨班

公开同步文库使用内容仓库的 `reading` 分支；`main` 保存带段后笔记的原版。内容仓库的发布脚本从确定的 `main` 提交生成移除段后笔记的阅读版，并在 `.reading-source.json` 中记录原始提交、转换版本和处理数量。不要将工作树中的未提交稿件直接打包发布。

维护者在服务端部署本仓库的 `scripts/import-reading-library.py`、`scripts/build-project-snapshot.py`，以及已审核的内容仓库 `scripts/publish_reading_branch.py`，然后按需或定时运行：

```bash
python3 scripts/import-reading-library.py \
  --source-url https://github.com/kotoba-rin/Lacan-Chinese-Translation-Project.git \
  --cache-dir /path/to/private-reading-cache \
  --output-dir /path/to/public-library \
  --base-url https://example.com/lctp-library/releases \
  --validator-script /path/to/trusted/publish_reading_branch.py
```

导入器只抓取 `reading`，不回退到 `main`。它检查分支中的来源记录，再由维护者部署的本地校验脚本核对转换结果；不会执行下载仓库里的代码。Git 缓存必须位于公开文库目录之外。同一版本不重复构建，并发任务通过文件锁互斥。抓取、来源校验或构建失败时，当前公开版本保持不变。代理可以通过任务自身的 `HTTPS_PROXY` 环境变量配置，无须修改整台机器的网络设置。

WordPress 继续使用下述只读版本接口和同源的单文件地址。客户端先读取清单，初始化研讨班时只同步术语表；点击课次同步时才获取对应原文、译文及引用的附件，不需要下载完整 ZIP。

知识库采用同样的目录与正文分离方式。新版快照在 `manifest.json` 顶层提供可选 `knowledge_entries`，每项含 `path`、`title`、`tags`、`excerpt`，存在别名时含 `aliases`；`path` 必须对应 `files` 中非空的知识卡 Markdown。仅收录提交对象中 `type: knowledge-card` 的文件，不收录 README 和空文件；摘录直接截取正文首段，最多 120 个 Unicode 字符。标题上限 300 字符，标签最多 64 项、每项 160 字符，别名最多 32 项、每项 300 字符。

客户端校验和缓存整个目录，在 Base 中搜索及筛选；只在用户选择词条时下载该卡及引用图片／PDF。旧快照缺少元数据时按文件名生成标题目录。目录缓存 v2 保留文件大小、校验值和知识元数据，并兼容旧 v1 缓存；缺少校验值时提示刷新目录。快照版本摘要覆盖生成器版本、文件记录与知识元数据，格式或索引变化生成新的不可变版本。

`manifest.json` 顶层的 `snapshot_generator` 标识当前索引生成器（当前为 `lctp-public-library-snapshot/3`）。导入器复用同一内容提交前，必须确认生成器匹配、`knowledge_entries` 存在且与已校验知识卡重新提取的元数据一致；旧版目录会生成新版本，已有不可变版本不会被覆盖。

## 生成快照

```bash
python3 scripts/build-project-snapshot.py \
  --source-root /path/to/Lacan-Chinese-Translation-Project \
  --output-dir /path/to/snapshot-output \
  --base-url https://kotoba-rin.com/lctp-library/releases \
  --revision HEAD
```

`--source-root` 必须为内容仓库根目录。脚本读取指定提交的 Git 对象，不读取工作树中的修改，也不会收录未跟踪文件。`--revision` 可指定本地分支、标签或提交。整个构建过程不访问 GitHub。

默认版本为 `r-<提交短 SHA>-<内容摘要>`；也可使用 `--version` 指定一个新的版本名称。版本目录一经创建便不可变：重复构建会校验并复用相同内容，内容不同或已有文件损坏时拒绝覆盖。

输出结构：

```text
snapshot-output/
  latest.json
  releases/<version>/
    release.json
    manifest.json
    project.zip
    files/
      README.md
      LICENSE
      texts/...
      知识库/...
      术语表/...
      assets/...
```

`release.json` 保存该不可变版本首次生成时的发布信息，供维护者复用版本；客户端只需读取公开接口返回的相同元数据。`latest.json` 在完整版本生成、校验或复用成功后才原子替换。构建失败保留先前的 `latest.json`。

## 拉康文库内容范围

公开内容目录为 `texts/`、`知识库/`、`术语表/`、`assets/`，另包含根目录的 `README.md`、`LICENSE`、`LICENSE.md` 和 `NOTICE.md`（存在时）。内容目录中的文件扩展名限定为：

```text
.md .jpeg .jpg .png .gif .svg .webp .avif .bmp .tif .tiff
.emf .wmf .pdf .csv .txt
```

隐藏文件、隐藏目录、配置与代码文件不进入快照。`.git/`、`.obsidian/`、插件凭据、会话与工作区配置都不属于公开内容。发布笔记来自指定提交；用户未提交的私人笔记不会被自动打包。

路径保留原始目录结构和 UTF-8 文件名，要求 Unicode NFC。构建拒绝符号链接、目录穿越、Windows 保留名称、非法字符、末尾空格或句点，以及大小写冲突。文件数量上限为 25,000；每个文件上限为 64 MiB，解压后总量上限为 512 MiB，压缩包上限为 256 MiB。

## 最新版本接口

两个公开只读接口分别返回本库的 `latest.json`，请求期间无需拉取仓库或重新压缩。读者无需 WordPress 账号或应用密码。以下示例使用拉康研讨班接口。

```json
{
  "schema_version": 1,
  "version": "r-0123456789ab-a1b2c3d4e5f6",
  "source_revision": "0123456789abcdef0123456789abcdef01234567",
  "published_at": "2026-11-09T12:00:00Z",
  "manifest_url": "https://kotoba-rin.com/lctp-library/releases/r-0123456789ab-a1b2c3d4e5f6/manifest.json",
  "manifest_sha256": "<64 lowercase hex characters>",
  "archive_url": "https://kotoba-rin.com/lctp-library/releases/r-0123456789ab-a1b2c3d4e5f6/project.zip",
  "archive_sha256": "<64 lowercase hex characters>",
  "archive_size": 123456,
  "file_count": 1
}
```

`source_revision` 用于追溯发布来源，客户端不据此调用 Git。最新版本入口使用 `Cache-Control: no-cache` 与内容 `ETag` 重新验证，避免缓存长期滞后；固定版本的清单、ZIP 与文件可使用长期不可变缓存。

## 文件清单与初装包

```json
{
  "schema_version": 1,
  "version": "r-0123456789ab-a1b2c3d4e5f6",
  "files": [
    {
      "path": "texts/s14-la-logique-du-fantasme/translation/Leçon-01.md",
      "size": 1024,
      "sha256": "<64 lowercase hex characters>",
      "url": "https://kotoba-rin.com/lctp-library/releases/r-0123456789ab-a1b2c3d4e5f6/files/texts/s14-la-logique-du-fantasme/translation/Le%C3%A7on-01.md"
    }
  ]
}
```

`size` 和 `sha256` 始终针对原文件字节，包括换行和二进制图片。URL 对 UTF-8 路径进行百分号编码。清单中的文件与 ZIP 条目一一对应，ZIP 中没有额外包裹目录。ZIP 固定条目顺序、时间戳与权限，同一内容生成相同压缩包。

完整 ZIP 可用于离线核验或单独导入空目录。请勿将整包直接解压到已有翻译库。插件界面按选定课次、篇目或知识卡下载，仅获取需要的文件。无变更时无需重新下载正文或图片。文件从新清单消失时应保留已有本地版本。

客户端在写入前校验路径、版本、完整性和大小。`state.json` 按文件路径保存上次成功同步的 SHA-256 校验值，不保存完整正文基线，也不向正文或 `.base` 配置写入校验字段。本地文件与该校验值不同，就跳过该文件所属的整课原译文及引用附件，不执行自动合并。改译文、备注、注释、笔记、空白和格式都按同一规则保护。既有文件缺少可信基线且与发布版本不同，也保守跳过。

被跳过文件的正文和基线都不推进，再次同步仍会跳过。缺失的本地文件在用户点击同步时重新下载，即使曾有旧版删除记录，也不再产生本地删除冲突。恢复成功后仅清除对应文件的旧删除状态；未选择课次和其他旧版冲突记录保留。历史冲突记录只读展示，不提供覆盖保存入口；不再保留旧版基线正文，无法据此还原三方比较。

下载前、下载后和写入时都检查本地正文与编辑器草稿。若期间发生变化，撤回本课由同步写入的内容，保留用户的新修改并返回跳过记录。真正的网络、校验和存储失败仍作为错误处理。引用附件从本次下载的暂存正文或经过校验的本地正文快照识别，无需长期另存一份正文。事务备份、恢复日志及原子状态替换继续使用，校验值仅在同步安全完成后保存；同步状态与缓存不上传服务器。

客户端不再生成 `bases/` 正文缓存。启动或同步时，在同步锁内先恢复未完成事务，再清理插件私有同步目录中旧的 `bases/<SHA-256>.bin` 文件；不删除文库正文、`state.json`、目录缓存、旧版冲突记录、上游冲突副本或事务恢复备份。事务备份与暂存下载文件仍按各自的恢复和提交流程管理。

发布顺序为先提供完整的固定版本文件，再更新最新版本入口。部署者需实际验证 HTTPS、中文路径、缓存响应头与完整包下载，确保客户端下载过程中不会混入另一个版本。
