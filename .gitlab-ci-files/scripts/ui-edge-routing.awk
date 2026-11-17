# Merge only the UI blocks into an installed edge config. Preserve all host routing.
# Usage: awk -f ui-edge-routing.awk canonical.cfg installed.cfg
NR == FNR {
  if (/BEGIN independent admin UI routing/) route = 1
  if (/BEGIN independent admin UI backend/) backend = 1
  if (route) routes = routes $0 "\n"
  if (backend) backends = backends $0 "\n"
  if (/END independent admin UI routing/) route = 0
  if (/END independent admin UI backend/) backend = 0
  next
}
/BEGIN independent admin UI routing/ { skip = 1 }
/BEGIN independent admin UI backend/ { skip = 1 }
skip {
  if (/END independent admin UI (routing|backend)/) skip = 0
  next
}
/^[[:space:]]*default_backend gateway[[:space:]]*$/ {
  printf "%s", routes
  inserted++
}
{ print }
END {
  if (inserted != 1 || routes == "" || backends == "" || skip) exit 1
  printf "%s", backends
}
