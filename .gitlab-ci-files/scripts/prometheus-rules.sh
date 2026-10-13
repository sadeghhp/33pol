#!/usr/bin/env bash
# Job: prometheus_rules. Runs on the RUNNER HOST; each check is one container.
#
# The image versions are the ones deploy/docker/docker-compose.yml runs. Keep them
# in step, or the rules are validated by a promtool the stack does not use.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="${CI_PROJECT_DIR:-$(cd "${here}/../.." && pwd)}"
registry="${MIRROR_REGISTRY:-docker.mofid.dev}"

prometheus="${registry}/prom/prometheus:v2.55.1"
alertmanager="${registry}/prom/alertmanager:v0.27.0"

alerts="${root}/deploy/prometheus/alerts"
config="${root}/deploy/docker/config"

echo "== promtool check rules"
docker run --rm -v "${alerts}:/alerts:ro" --entrypoint promtool "${prometheus}" \
  check rules /alerts/33pol.yml /alerts/33pol-writer.yml /alerts/33pol-scrape.yml /alerts/33pol-probe.yml \
    /alerts/33pol-providers.yml

# check rules only parses. These evaluate the expressions against synthetic series,
# which is what catches a rule that is valid and can never fire.
echo "== promtool test rules"
docker run --rm -v "${alerts}:/alerts:ro" --entrypoint promtool "${prometheus}" \
  test rules /alerts/tests/33pol-rate-limit_test.yml \
    /alerts/tests/33pol-scrape_test.yml /alerts/tests/33pol-tenant-throttled_test.yml \
    /alerts/tests/33pol-callers_test.yml /alerts/tests/33pol-slo_test.yml \
    /alerts/tests/33pol-probe_test.yml /alerts/tests/33pol-key-spike_test.yml \
    /alerts/tests/33pol-providers_test.yml

# The observability profile mounts these as they are, so a config that does not load
# is a Prometheus that does not start, or one that fires alerts nobody receives.
echo "== promtool check config"
docker run --rm -v "${config}:/config:ro" -v "${alerts}:/etc/prometheus/alerts:ro" \
  --entrypoint promtool "${prometheus}" \
  check config --syntax-only /config/prometheus.yml

# The templates are mounted where the configs name them, so check-config parses them too.
echo "== amtool check-config"
docker run --rm -v "${config}:/config:ro" \
  -v "${config}/alertmanager-templates:/etc/alertmanager/templates:ro" \
  --entrypoint amtool "${alertmanager}" \
  check-config /config/alertmanager.yml /config/alertmanager.teams.yml.example \
    /config/alertmanager.telegram.yml.example

# Parsing does not run the template. This renders it for a group of firing and resolved alerts,
# as Alertmanager does for Telegram (HTML), and fails on an action that cannot be evaluated.
echo "== amtool template render"
docker run --rm -v "${config}/alertmanager-templates:/etc/alertmanager/templates:ro" \
  --entrypoint amtool "${alertmanager}" \
  template render --template.glob='/etc/alertmanager/templates/*.tmpl' --template.type=html \
    --template.data=/etc/alertmanager/templates/tests/group.json \
    --template.text='{{ template "33pol.telegram.message" . }}'
