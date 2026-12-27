#!/usr/bin/env bash
# Prints the settings the API needs for SEARCH_BACKEND=azure. They contain keys, so send them
# straight to the git-ignored file:  infra/api-env.sh >> ../api/.env
set -euo pipefail
GROUP=${GROUP:-rg-cogniflow}
SUFFIX=$(az account show --query id -o tsv | shasum | cut -c1-8)
STORAGE=cogniflow$SUFFIX
SEARCH=cogniflow-search-$SUFFIX
CONNECTION=$(az storage account show-connection-string --name "$STORAGE" \
  --resource-group "$GROUP" --query connectionString -o tsv)
KEY=$(az search admin-key show --service-name "$SEARCH" --resource-group "$GROUP" \
  --query primaryKey -o tsv)
cat <<ENV

# Azure (used only with SEARCH_BACKEND=azure)
AZURE_STORAGE_CONNECTION_STRING="$CONNECTION"
AZURE_SEARCH_ENDPOINT=https://$SEARCH.search.windows.net
AZURE_SEARCH_INDEX=chunks
AZURE_SEARCH_API_KEY=$KEY
ENV
