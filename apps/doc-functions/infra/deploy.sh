#!/usr/bin/env bash
# Creates everything the ingestion needs in Azure and deploys the function. Safe to run again.
#
# Needs: az (signed in with `az login`), func (Azure Functions Core Tools 4; set FUNC to its path
# if it is not on the PATH), the .venv of this folder, and OPENAI_API_KEY in the environment or in
# apps/api/.env.
#
# Remove everything again with: az group delete --name rg-cogniflow
set -euo pipefail
cd "$(dirname "$0")/.."

GROUP=${GROUP:-rg-cogniflow}
LOCATION=${LOCATION:-swedencentral}
SEARCH_LOCATION=${SEARCH_LOCATION:-$LOCATION} # free search services are not offered everywhere
FUNC=${FUNC:-func}
INDEX=chunks

# Storage, search and function names are global, so add a suffix that is stable per subscription.
SUFFIX=$(az account show --query id -o tsv | shasum | cut -c1-8)
STORAGE=cogniflow$SUFFIX
SEARCH=cogniflow-search-$SUFFIX
APP=cogniflow-ingest-$SUFFIX
TOPIC=cogniflow-uploads

# Read before anything is created, so a missing key fails early. Never printed.
OPENAI_API_KEY=${OPENAI_API_KEY:-$(sed -n 's/^OPENAI_API_KEY=//p' ../api/.env | tr -d "\"'\r")}
[ -n "$OPENAI_API_KEY" ] || { echo "OPENAI_API_KEY is not set" >&2; exit 1; }

export AZURE_CORE_ONLY_SHOW_ERRORS=true AZURE_CORE_OUTPUT=none
step() { printf '\n== %s\n' "$1"; }

step "Resource providers"
for ns in Storage Web Search EventGrid Insights OperationalInsights; do
  az provider register --namespace "Microsoft.$ns" --wait
done

step "Resource group $GROUP ($LOCATION)"
az group create --name "$GROUP" --location "$LOCATION"

step "Storage account $STORAGE"
az storage account create --name "$STORAGE" --resource-group "$GROUP" --location "$LOCATION" \
  --sku Standard_LRS --kind StorageV2 --allow-blob-public-access false --min-tls-version TLS1_2
CONNECTION=$(az storage account show-connection-string --name "$STORAGE" \
  --resource-group "$GROUP" --query connectionString -o tsv)
for container in documents results; do
  AZURE_STORAGE_CONNECTION_STRING=$CONNECTION az storage container create --name "$container"
done

step "Search service $SEARCH (free tier, $SEARCH_LOCATION)"
if ! az search service show --name "$SEARCH" --resource-group "$GROUP" 2>/dev/null; then
  az search service create --name "$SEARCH" --resource-group "$GROUP" \
    --location "$SEARCH_LOCATION" --sku free
fi
SEARCH_ENDPOINT=https://$SEARCH.search.windows.net
SEARCH_API_KEY=$(az search admin-key show --service-name "$SEARCH" --resource-group "$GROUP" \
  --query primaryKey -o tsv)
SEARCH_ENDPOINT=$SEARCH_ENDPOINT SEARCH_INDEX=$INDEX SEARCH_API_KEY=$SEARCH_API_KEY \
  .venv/bin/python infra/create_index.py

step "Function app $APP"
if ! az functionapp show --name "$APP" --resource-group "$GROUP" 2>/dev/null; then
  az functionapp create --name "$APP" --resource-group "$GROUP" --storage-account "$STORAGE" \
    --flexconsumption-location "$LOCATION" --runtime python --runtime-version 3.12
fi
az functionapp config appsettings set --name "$APP" --resource-group "$GROUP" --settings \
  "DOCUMENTS_STORAGE=$CONNECTION" \
  "SEARCH_ENDPOINT=$SEARCH_ENDPOINT" \
  "SEARCH_INDEX=$INDEX" \
  "SEARCH_API_KEY=$SEARCH_API_KEY" \
  "OPENAI_API_KEY=$OPENAI_API_KEY"

step "Function code"
"$FUNC" azure functionapp publish "$APP" --python

step "Event Grid: new files in 'documents' call the function"
STORAGE_ID=$(az storage account show --name "$STORAGE" --resource-group "$GROUP" --query id -o tsv)
if ! az eventgrid system-topic show --name "$TOPIC" --resource-group "$GROUP" 2>/dev/null; then
  az eventgrid system-topic create --name "$TOPIC" --resource-group "$GROUP" \
    --location "$LOCATION" --topic-type Microsoft.Storage.StorageAccounts --source "$STORAGE_ID"
fi
# The Functions host creates this key when it first loads the blob trigger.
for _ in $(seq 1 12); do
  BLOB_KEY=$(az functionapp keys list --name "$APP" --resource-group "$GROUP" \
    --query systemKeys.blobs_extension -o tsv)
  [ -n "$BLOB_KEY" ] && break
  sleep 5
done
[ -n "$BLOB_KEY" ] || { echo "The function app has no blobs_extension key yet" >&2; exit 1; }
az eventgrid system-topic event-subscription create --name ingest-document \
  --system-topic-name "$TOPIC" --resource-group "$GROUP" \
  --endpoint "https://$APP.azurewebsites.net/runtime/webhooks/blobs?functionName=Host.Functions.ingest_document&code=$BLOB_KEY" \
  --included-event-types Microsoft.Storage.BlobCreated \
  --subject-begins-with /blobServices/default/containers/documents/

printf '\nDone. Storage: %s  Search: %s  Function: %s\n' "$STORAGE" "$SEARCH" "$APP"
