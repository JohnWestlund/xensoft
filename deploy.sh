#!/usr/bin/env bash
# Uploads sites/ to the site bucket and clears CloudFront's cache (README.md).
#   ./deploy.sh             upload and invalidate
#   ./deploy.sh --dry-run   list what would change, touch nothing
# Credentials: deploy.env next to this script (git ignores it; copy deploy.env.example) names the AWS profile and,
# if they aren't the defaults, the config and credentials files it lives in. Whatever the calling shell has set
# (another account's profile, a GovCloud region, keys in the environment) is ignored, and the upload stops unless
# the signed-in account is the one that owns the sites. STACK (default xensoft-sites) picks the stack.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
stack="${STACK:-xensoft-sites}"
region=us-east-1
account=672818891691
sites="$here/sites"
dry=()
[ "${1:-}" = "--dry-run" ] && dry=(--dryrun)

# Start from a clean slate: no keys from the environment, no profile or region from another account's setup.
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE AWS_DEFAULT_PROFILE
XENSOFT_AWS_PROFILE=xensoft-deploy
[ -f "$here/deploy.env" ] && . "$here/deploy.env"
export AWS_PROFILE="$XENSOFT_AWS_PROFILE" AWS_REGION="$region" AWS_DEFAULT_REGION="$region"
[ -n "${XENSOFT_AWS_CONFIG_FILE:-}" ] && export AWS_CONFIG_FILE="$XENSOFT_AWS_CONFIG_FILE"
[ -n "${XENSOFT_AWS_CREDENTIALS_FILE:-}" ] && export AWS_SHARED_CREDENTIALS_FILE="$XENSOFT_AWS_CREDENTIALS_FILE"

signed_in="$(aws sts get-caller-identity --query Account --output text 2>&1)" || {
    echo "Can't sign in to AWS with profile $AWS_PROFILE: $signed_in" >&2
    echo "Check deploy.env (see deploy.env.example and README.md \"Deploying\")." >&2
    exit 1
}
if [ "$signed_in" != "$account" ]; then
    echo "Profile $AWS_PROFILE is account $signed_in, not the sites' account $account. Nothing uploaded." >&2
    exit 1
fi
echo "Signed in as $(aws sts get-caller-identity --query Arn --output text)"

output() {
    aws cloudformation describe-stacks --region "$region" --stack-name "$stack" \
        --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text
}
bucket="$(output BucketName)"
distribution="$(output DistributionId)"
echo "Stack $stack: bucket $bucket, distribution $distribution"

# Unreleased apps' sites (unreleased) stay off the bucket. The excludes go last on each sync, because the AWS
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
