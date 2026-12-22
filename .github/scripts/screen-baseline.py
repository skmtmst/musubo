#!/usr/bin/env python3
"""Choose an ancestor with a real product-source difference for the equivalence proof."""
import os
import subprocess


def select(workspace, start):
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=workspace, text=True).strip()
    subprocess.run(['git', 'merge-base', '--is-ancestor', start, 'HEAD'], cwd=workspace, check=True)
    for sha in git('rev-list', '--first-parent', '--max-count=100', start).splitlines():
        result = subprocess.run(['git', 'diff', '--quiet', sha, 'HEAD', '--', 'apps/web/src', 'packages'], cwd=workspace)
        if result.returncode == 1:
            return sha
        if result.returncode != 0:
            raise ValueError('Cannot inspect comparison baseline')
    raise ValueError('No ancestor with a product source difference; equivalence proof must not be vacuous')


if __name__ == '__main__':
    sha = select('.', os.environ['BASE_SHA'])
    print('Comparison baseline with product changes: ' + sha)
    with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
        output.write('base_sha=' + sha + '\n')
