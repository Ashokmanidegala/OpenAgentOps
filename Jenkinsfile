/*
 * OpenAgentOps CI/CD (GitHub -> Jenkins -> Docker Hub -> EC2 / local Cloudflare)
 *
 * Jenkins prerequisites:
 *  - Credentials: "dockerhub-creds" (username + password/token)
 *  - Credentials: "ec2-ssh-key" (SSH private key for the EC2 deploy user)
 *  - Job env: DOCKERHUB_USER, EC2_HOST, EC2_USER (or pass via job parameters)
 *  - GitHub webhook: http://<jenkins-host>/github-webhook/ (push events),
 *    plus pollSCM fallback below.
 */
pipeline {
    agent any

    parameters {
        choice(
            name: 'DEPLOY_TARGET',
            choices: ['ec2', 'local-cloudflare', 'both', 'none'],
            description: 'Where to deploy after the image is pushed to Docker Hub'
        )
        string(name: 'DOCKERHUB_USER', defaultValue: '', description: 'Docker Hub username / namespace')
        string(name: 'EC2_HOST', defaultValue: '', description: 'EC2 public IP or DNS (ec2 deploy only)')
        string(name: 'EC2_USER', defaultValue: 'ec2-user', description: 'EC2 SSH user')
    }

    triggers {
        pollSCM('H/5 * * * *')
    }

    options {
        timestamps()
        disableConcurrentBuilds()
    }

    environment {
        IMAGE_NAME = "${params.DOCKERHUB_USER ?: env.DOCKERHUB_USER ?: 'ashokmanidegala'}/openagentops"
        IMAGE_TAG  = "${BUILD_NUMBER}"
    }

    stages {
        stage('Checkout') {
            steps {
                checkout scm
            }
        }

        stage('Unit tests') {
            steps {
                sh 'npm ci --no-audit --no-fund'
                sh 'npm run evals'
            }
        }

        stage('Quality checks') {
            steps {
                sh 'npm run check'
            }
        }

        stage('Package image') {
            steps {
                sh "docker build -t ${IMAGE_NAME}:${IMAGE_TAG} -t ${IMAGE_NAME}:latest ."
            }
        }

        stage('Push to Docker Hub') {
            steps {
                withCredentials([usernamePassword(
                    credentialsId: 'dockerhub-creds',
                    usernameVariable: 'DOCKERHUB_LOGIN',
                    passwordVariable: 'DOCKERHUB_TOKEN'
                )]) {
                    sh 'echo "$DOCKERHUB_TOKEN" | docker login -u "$DOCKERHUB_LOGIN" --password-stdin'
                    sh "docker push ${IMAGE_NAME}:${IMAGE_TAG}"
                    sh "docker push ${IMAGE_NAME}:latest"
                }
            }
        }

        stage('Deploy to EC2') {
            when {
                expression { params.DEPLOY_TARGET in ['ec2', 'both'] }
            }
            steps {
                sshagent(['ec2-ssh-key']) {
                    sh """
                        EC2_HOST='${params.EC2_HOST ?: env.EC2_HOST}' \\
                        EC2_USER='${params.EC2_USER ?: env.EC2_USER ?: 'ec2-user'}' \\
                        IMAGE_NAME='${IMAGE_NAME}' \\
                        IMAGE_TAG='${IMAGE_TAG}' \\
                        bash scripts/deploy-ec2.sh
                    """
                }
            }
        }

        stage('Deploy locally via Cloudflare Tunnel') {
            when {
                expression { params.DEPLOY_TARGET in ['local-cloudflare', 'both'] }
            }
            steps {
                sh """
                    IMAGE_NAME='${IMAGE_NAME}' \\
                    IMAGE_TAG='${IMAGE_TAG}' \\
                    bash scripts/deploy-local-cloudflare.sh
                """
            }
        }
    }

    post {
        always {
            sh 'docker logout || true'
            cleanWs()
        }
        success {
            echo "Deployed ${IMAGE_NAME}:${IMAGE_TAG} to ${params.DEPLOY_TARGET}"
        }
    }
}
