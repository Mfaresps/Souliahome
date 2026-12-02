// Inline Pipeline for a separate Jenkins job «souliahome-tests»: runs the whole test suite on ANY branch,
// WITHOUT deploying. Used to try a branch before it is merged into main.
//
// Safety:
// - Works in this job's own Jenkins workspace (a fresh clone). /opt/Souliahome (the live copy) is only READ
//   for its remote address — its files, branch and containers are never changed.
// - No deploy stage. The test databases are throw-away containers (see ci/run-tests.sh).
pipeline {
  agent any

  options {
    disableConcurrentBuilds()
    buildDiscarder(logRotator(numToKeepStr: '15'))
    timeout(time: 60, unit: 'MINUTES')
  }

  parameters {
    string(name: 'BRANCH', defaultValue: 'phase1/foundation', description: 'Branch to test (nothing is deployed)')
  }

  stages {
    stage('Checkout branch') {
      steps {
        sh '''
          set -eu
          rm -rf repo
          # The first build of a new job runs before Jenkins has registered the parameter.
          BRANCH="${BRANCH:-phase1/foundation}"
          # The live copy's own remote address (it may carry the access key — never printed).
          URL=$(git -C /opt/Souliahome remote get-url origin)
          git clone --quiet --depth 1 --branch "$BRANCH" "$URL" repo
          echo "Testing branch $BRANCH at:"
          git -C repo log -1 --oneline
        '''
      }
    }

    stage('Tests') {
      steps {
        sh '''
          set -eu
          cd repo
          sh ci/run-tests.sh
        '''
      }
    }
  }

  post {
    always {
      sh 'rm -rf repo || true'
    }
  }
}
