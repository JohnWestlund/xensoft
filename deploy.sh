#!/usr/bin/env bash
# Uploads web/sites to the site bucket and clears CloudFront's cache (web/README.md).
#   web/deploy.sh             upload and invalidate
#   web/deploy.sh --dry-run   list what would change, touch nothing
# STACK (default xensoft-sites) and AWS_PROFILE pick the stack and credentials.
set -euo pipefail

stack="${STACK:-xensoft-sites}"
region=us-east-1
sites="$(cd "$(dirname "$0")" && pwd)/sites"
dry=()
[ "${1:-}" = "--dry-run" ] && dry=(--dryrun)

output() {
    aws cloudformation describe-stacks --region "$region" --stack-name "$stack" \
        --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text
}
bucket="$(output BucketName)"
distribution="$(output DistributionId)"
echo "Stack $stack: bucket $bucket, distribution $distribution"

# Unreleased apps' sites (web/unreleased) stay off the bucket. The excludes go last on each sync, because the AWS
# CLI applies the last filter that matches. An excluded folder that was uploaded before is not
# deleted by --delete; remove it with: aws s3 rm --recursive "s3://$bucket/<name>/"
skip=()
while read -r name; do
    case "$name" in ""|"#"*) continue ;; esac
    skip+=(--exclude "$name/*")
    echo "Skipping $name (unreleased)"
done < "$(dirname "$sites")/unreleased"

# ${dry[@]+...}: an empty array is "unbound" to macOS bash 3.2 under set -u.
common=(--delete --exclude ".DS_Store" --exclude "*/.DS_Store" ${dry[@]+"${dry[@]}"})
# Pages and text change often: browsers recheck after 5 minutes. Images and fonts: a day.
aws s3 sync "$sites" "s3://$bucket" "${common[@]}" \
    --exclude "*" --include "*.html" --include "*.txt" --include "*.css" ${skip[@]+"${skip[@]}"} \
    --cache-control "public, max-age=300"
aws s3 sync "$sites" "s3://$bucket" "${common[@]}" \
    --exclude "*.html" --exclude "*.txt" --exclude "*.css" ${skip[@]+"${skip[@]}"} \
    --cache-control "public, max-age=86400"

if [ ${#dry[@]} -eq 0 ]; then
    # One "/*" path counts as one of the 1,000 free invalidation paths each month.
    aws cloudfront create-invalidation --distribution-id "$distribution" --paths "/*" \
        --query "Invalidation.Id" --output text
    echo "Deployed. CloudFront refreshes within a few minutes."
fi
