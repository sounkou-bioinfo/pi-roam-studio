# Carolina Cloud (`sounkou-bioinfo.carolina-cloud`)

Life-sciences cloud compute (QEMU/KVM VMs and RStudio/Marimo/Genomics containers), Nextflow pipelines, S3 buckets, and billing projects for Pi Roam — built directly over the [Carolina Cloud REST API](https://api.carolinacloud.io/api/docs/) with native Pi Roam human-in-the-loop dialogues.

## Human-in-the-loop safety
- **Setup dialogue (`CarolinaSetupRequest`):** When no API key is configured, the agent calls `carolina_request_setup`, which opens an interactive card in the chat and **Waiting for me** Inbox. You paste your key directly into the masked input, Pi Roam verifies it live against `GET /api/whoami/`, and saves it server-side with `0600` permissions (never exposed to the LLM).
- **Approval dialogue (`CarolinaApproveRequest`):** Every destructive (`delete_instance`, `stop_instance`, `restore_instance`, `cancel_pipeline`, `delete_bucket`, `archive_project`), billable (`create_instance`, `clone_instance`, `launch_pipeline`, `create_bucket`), or mutating operation requires explicit human approval from an inline confirmation card before the server calls Carolina Cloud.

## Read-only agent tools
- `carolina_whoami`, `carolina_list_instances`, `carolina_get_instance`, `carolina_instance_stats`
- `carolina_list_pipelines`, `carolina_get_pipeline`
- `carolina_list_buckets`, `carolina_list_projects`, `carolina_project_spend`
